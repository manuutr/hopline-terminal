# TFTP server (1.5)

A built-in TFTP server lets an engineer on the bench do two things. They can let a device fetch a firmware image or a configuration from a folder on their machine. They can also let a device send a configuration, a crash file or a `show tech` into that folder. The server is local, ad hoc and on demand. It runs only while the engineer has it open, for a bounded time, for addresses the engineer names. It is not a TFTP service for the estate: no saved servers, no auto-start, nothing for other engineers (the NetworkBricks boundary).

It is the riskiest feature in the release: an unauthenticated UDP listener that reads and writes local files. Every decision below starts from that.

Protocols: RFC 1350 (TFTP), RFC 2347 (option extension), RFC 2348 (`blksize`), RFC 2349 (`tsize` only). The RFC 2349 `timeout` option and RFC 7440 `windowsize` are not supported (§ 9.3).

**Status.** The phase 1 note went through a security review. The verdict was "implement with these changes", and this version includes them. Review items are cited as **B1–B9** (blocking fixes), **OP1–OP4** (open points decided) and **cut** (left out of v1). Where a fact could not be verified from a primary source, the note says so, and § 4.4 lists what still needs a real system.

## 1. Summary of decisions

| # | Decision |
| --- | --- |
| T1 | A dedicated `utilityProcess` (`tftp-host`), spawned at start and killed at stop. It has a minimal environment and holds no secrets. Main is the policy point and runs a watchdog (B7, B9). |
| T2 | One server at a time. It starts only after a **main-owned native confirmation** that lists everything the run will do (B1). It runs for a time box measured with a monotonic clock, shown as a countdown in the status bar. It stops on: quit, the last window closing, sleep, resume, screen lock, vault lock, process exit and the deadline. Nothing restores it. |
| T3 | **IPv4 only** (cut: IPv6). It binds one address that the user picks from the machine's live interface list. Main matches the choice against that list, so a wildcard is impossible by construction. The single exception is a main-derived macOS fallback for port 69, serve-only (§ 4.4, B2, OP2). |
| T4 | Port 69 by default. Hopline never escalates privileges. When 69 is refused, the dialog says why and points to the guide, which has the per-OS fixes (cut: in-dialog snippets). |
| T5 | A per-run allowlist of IPv4 addresses, fixed for the run (cut: mid-run changes). The default is the active tab's peer address when the connection is direct. The gate compares canonical address bytes before any byte of the datagram is parsed (B6). Everything else is dropped silently and counted. |
| T6 | One flat folder per run, chosen in main's OS dialog and re-checked on every start (B2). Names are served only if they match a directory listing byte for byte (B3). Receiving is per-run opt-in: new files only, fixed caps, mode 0600, and never served back in the same run (B8). |
| T7 | Team policy keys `disableTftpServer` and `disableTftpReceive` (booleans, like `disableUpdates`). An invalid policy sets both (B9). Read-only mode does not gate the TFTP server (OP1). |
| T8 | Audit source `tftp`: start, stop, extensions, each transfer, and capped refusals. Drops are counted into the stop row. No migration (§ 7.3). |
| T9 | `blksize` up to 1468, `tsize`; nothing else is negotiated. Block numbers roll over to 0. At most one packet per request before the peer is verified. Duplicate ACKs never trigger a send (Sorcerer's Apprentice). Each transfer socket is `connect()`ed to its peer (B6). |
| T10 | Neither the assistant nor fleet has a tool for it. The device-side `copy … tftp:` stays deny-listed for anything Hopline sends; the engineer types it. Entry points are the palette and the status bar only (cut: File menu, Files panel, keybinding, notifications). |

## 2. Process placement

### 2.1 Options

| Option | For | Against |
| --- | --- | --- |
| Main | Simplest. Main already owns local files (ARCHITECTURE § 2.4). | A UDP flood or a parser hang lands on the thread that serves IPC and the UI. That is the process holding the vault key, the verdict HMAC key and the API keys. ARCHITECTURE § 2 decision D1 moved transports out of main for exactly this reason. |
| Session host | It already owns "all network I/O". | It holds the verdict HMAC secret and every device session. A flood would starve terminal I/O for every tab. |
| **Dedicated `tftp-host` utilityProcess** | It holds no secrets and no device sessions. A flood or a crash takes down only the TFTP server. Killing the process is a stop nobody can argue with. | One more process (~30 MB) while a server runs, and a small control protocol. |

**Decision T1:** a dedicated `tftp-host` utilityProcess, spawned by main on start and killed on stop.

- Code: entry `src/tftp-host/index.ts`; the pure protocol engine lives in `packages/transports/src/tftp/`.
- **Environment (B9).** The process does not get `hostEnv()`. It gets a minimal allowlist:
  - every OS: `PATH`;
  - Windows: `SystemRoot`, `SYSTEMDRIVE`, `WINDIR`, `TEMP`, `TMP` (Winsock and PowerShell need them);
  - every OS: `LANG`;
  - in e2e builds only: `HOPLINE_E2E`.

  Nothing else passes: no `SSH_AUTH_SOCK`, no provider keys, no `HOPLINE_*` switches. A test asserts this.

### 2.2 Who opens files

ARCHITECTURE § 2.4 says "main owns every local file". TFTP is an exception, on purpose:

- TFTP is lock-step. One block is one datagram and one ACK, so a 1 GB image is about 730,000 round trips. Relaying every block over IPC to main would put packet-rate work back on main's thread, driven by an unauthenticated sender.
- The bug class that matters is a logic error (a path escaping the folder). That is equally dangerous whichever process opens the file, so the defence is the directory-listing match (§ 6.2), which is pure and heavily tested.
- What isolation buys is crash and flood containment, and a process with nothing worth stealing.

Bounds on the exception:

- Main resolves the folder (`realpath`) on every start. The § 6.1 refusals compare real paths, so a symlinked ancestor can't disguise home or Hopline's data folder; home and the data folder are realpath'ed too and also compared by identity. It sends the resolved path and its identity (`dev`, `ino` as decimal strings from a `{ bigint: true }` stat, B4).
- `tftp-host` opens only `join(folder, name)`, where `name` is a byte-exact entry of its own listing of that folder (§ 6.2). It re-checks the folder's identity before each open.
- The host receives no other path, and no message type carries one after `start`.

**Accepted limit.** A utilityProcess is not OS-sandboxed: it has the user's file access. Mitigations:

- a memory-safe language;
- the allowlist gate in front of the parser;
- a minimal environment;
- the time box.

### 2.3 Control protocol (main ↔ tftp-host)

Messages go over a dedicated `MessageChannelMain` port that main sends at fork time. Every message is validated with zod in the host.

- Main → host:
  - `start {bind, port, wildcard, allow: string[], folder: {path, dev, ino}, receive, durationMs, graceMs}` (serving is always on; the host refuses `wildcard` together with `receive`)
  - `extend {durationMs}`, which carries the new **remaining** duration, never a wall-clock time (B7)
  - `wind-down {reason}` (a locked screen or vault)
  - `stop {reason}`
  - `ping` every 2 s
- Host → main:
  - `started {port}`
  - `bind-error {code}`
  - events throttled to 4 per second per transfer: `transfer {id, dir, client, file, bytes, total?, state, sha256?, error?}`
  - `drops {drops: {packets, distinct, overflow, sources}, rateDrops}`, aggregated and at most 1 per second
  - `refused {client, dir, file, why}`
  - `winding-down {reason}`
  - `folder-replaced`
  - `stopped {reason, drops, rateDrops}`

There is no `allow` message and no `mode` message (B1): changing the allowlist or the modes means stop and start again.

**Parent death (B7).** The host exits when its port closes. It also exits when no `ping` has arrived for 10 s. Main sends `stop`, then calls `kill()` after 3 s if `exit` has not arrived. On POSIX that is SIGTERM; main then sends `process.kill(pid, 'SIGKILL')` after another 2 s.

## 3. Lifecycle

### 3.1 Start

Start happens only from the TFTP dialog's **Start** button, which the palette's **Start TFTP server…** opens.

`tftp:start` in main does this:

1. Re-checks the policy.
2. Resolves the bind against a fresh `os.networkInterfaces()` (IPv4, not internal, unless it is loopback).
3. Re-runs every folder refusal (§ 6.1).
4. Lists the folder.
5. Shows **its own** `dialog.showMessageBox`, a native confirmation. Its message is "Start a TFTP server on 10.20.0.5:69?" Its detail lists:
   - the folder;
   - the number of files served;
   - the allowed addresses;
   - whether receiving is on;
   - the time limit.

   The default and cancel button is **Cancel** (B1). Without a click on **Start server** there, nothing is spawned.

The renderer cannot answer the box for the user. e2e uses the existing stubbed-dialog mechanism (CONTRIBUTING rule 8).

There is no auto-start, no restore after restart, no saved server on a session, and nothing in snippets, the button bar, the assistant or fleet.

**One at a time.** Main refuses a second start while a run exists, including while a confirmation box is open.

### 3.2 Time box (B7)

- Choices are 5, 15 (default), 30 and 60 minutes.
- **Extend 15 min** is available while running. A run's total, counting extensions, never exceeds 120 minutes; main refuses an extension past that.
- Both processes measure durations with a monotonic clock (`performance.now()`), never by comparing to a wall-clock deadline.
- Main also records the wall-clock start. On every 5-second tick, and on `powerMonitor` `resume`, it stops the run if wall time since start exceeds the allowed total (plus slack), or, once winding down, wall time since the wind-down exceeds the grace. The grace applies only once winding down. Main's monotonic backstop works the same way: the deadline plus slack while running, re-armed to the grace plus 5 seconds when the host reports winding down. This catches a suspend main never heard about, and a monotonic clock that paused while the machine slept.

### 3.3 Deadline and wind-down

At the deadline, the host **closes the request socket**, so no new request is even received, and sends `winding-down`.

- Transfers already in flight continue for at most **30 minutes** (OP3: a hard cap that can't be extended).
- The status bar then says "TFTP · finishing 1 transfer", and **Stop** still ends everything at once.
- Main kills the process at deadline + 30 min + 5 s regardless. When no transfer is active, the host exits by itself at the deadline.

### 3.4 Stopping

| Trigger | Kind |
| --- | --- |
| The user's **Stop** | immediate |
| App quit (`before-quit`) | immediate |
| The last window closing (B7) | immediate |
| `powerMonitor` `suspend`, `shutdown`, `resume` | immediate |
| `powerMonitor` `lock-screen` | wind-down |
| The vault locking | wind-down |
| Main's 5-second tick seeing `getSystemIdleState` = `locked` (Linux has no lock-screen event) | wind-down |
| `tftp-host` exiting unexpectedly | audited as `error` |
| The deadline | wind-down |

Wind-down is the same as the deadline: the request socket closes and in-flight transfers finish within the grace period. The sleep and lock hooks are wired directly, because a keychain-mode vault never locks. A lock that arrives while the host is still starting is kept and applied as soon as it has started. A run can't start while the vault is locked. A second stop (a later lock, the tick, quit) never stacks another kill.

The idle auto-lock of a master-password vault can fire during a long transfer with no keyboard input. The transfer then completes, but the server ends with it. The guide says so.

The tab closing does not stop the server, and a session-host restart does not affect it.

## 4. Binding and port

### 4.1 Address selection

- `tftp:interfaces` returns the machine's IPv4 addresses from `os.networkInterfaces()`, loopback included. Loopback is useful for containerlab or GNS3 on the same machine, and for the e2e test.
- The dialog shows `eth0 · 10.20.0.5/24`, and the renderer sends back `{iface, address}`. Main finds that exact pair in a fresh list at start and refuses anything else. `0.0.0.0` and other spellings are never in the list.
- **Preselection.** A new session-host message, `peer {tabId}`, returns the tab socket's `{remote, local}` addresses. It answers only for a direct SSH (no jump hosts), Telnet or raw TCP tab; for anything else it returns null. Main answers `tftp:peer` only for a tab the calling window owns (B2).
  - When there is a peer, the bind preselects the socket's local address, the address the OS already uses to reach that device.
  - The allowlist preselects the remote address.
  - IPv4-mapped forms are normalised; an IPv6 peer gives no preselection.

### 4.2 Port 69 and privileges: the facts

| Platform | Binding UDP 69 as a normal user | Source | Confidence |
| --- | --- | --- | --- |
| Linux | Refused (`EACCES`) unless the process has `CAP_NET_BIND_SERVICE` or `net.ipv4.ip_unprivileged_port_start` ≤ 69. The sysctl exists since kernel 4.11, is per network namespace, and defaults to 1024. `setcap` does not work on an AppImage (`nosuid` FUSE mount). | Kernel docs (`ip-sysctl`), capabilities(7) | High |
| macOS | Since Mojave (10.14), a normal user may bind ports below 1024 **on the wildcard address**. A **specific** address below 1024 still gives `EACCES`, reported unchanged on macOS 26 beta. Undocumented; an Apple DTS engineer confirmed the first behaviour was intentional. | [Apple developer forums 674179](https://developer.apple.com/forums/thread/674179) | Medium: forum reports |
| macOS | The Application Firewall, when on, may ask once to accept incoming connections for the signed app. | Platform knowledge | Medium |
| Windows | No privileged ports. Defender Firewall prompts the first time the app listens. Adding the rule needs admin rights; without the rule, inbound datagrams are dropped silently. | Platform knowledge | High (port), medium (prompt timing) |

### 4.3 What device CLIs can target

| Platform | TFTP URL and port | Source | Confidence |
| --- | --- | --- | --- |
| Cisco IOS / IOS-XE | `tftp:[[//location]/directory]/filename`. No port in the documented syntax; community reports say 69 is used. | IOS Configuration Fundamentals; Cisco community | Medium. Treat as 69 only. |
| Cisco NX-OS | `copy tftp://host/file bootflash: vrf management`. No port in any example. | Cisco community; NX-API docs | Low–medium. Treat as 69 only. |
| Junos | `file copy` documents scp, ftp, http(s) and sftp URLs; **tftp is not listed**. | [Junos URL formats](https://networkingdocs.hpe.com/documentation/us/en/software/junos/junos-overview/topics/concept/junos-software-formats-filenames-urls.html) | High. The guide says to use the Files panel (SCP). |
| FortiOS | `execute restore image tftp <file> <server>`. The FTP variants document `[:port]`; the TFTP variants do not. | FortiOS 7.4 CLI reference | High: 69 only |
| AOS-CX | `tftp://<IP>[:<PORT-NUM>][;blocksize=<VAL>]/<FILE>`, plus `vrf`. | [AOS-CX 10.14 `copy <REMOTE-URL>`](https://arubanetworking.hpe.com/techdocs/AOS-CX/10.14/HTML/fundamentals_8400/Content/Chp_Cfg_FW_mgt/FW_mgt_cmds/cop-rem-url.htm) | High: a port works |
| Arista EOS, IOS-XR, others | Not verified. | — | Unknown |

The common Cisco and Fortinet case needs port 69, so "use 6969" is a fallback only for some platforms.

### 4.4 When the bind fails

The port field accepts 1–65535. It also accepts 0, but only when `HOPLINE_E2E` is set and the app is not packaged.

- **`EACCES` on Linux.** The run does not start. The dialog says: "Linux only lets privileged programs use port 69. Use a port above 1023 for devices that accept one (AOS-CX), or see the user guide (Connections › TFTP server) for the one-time fix." The guide has three ways out:
  - the `sysctl` line, with its trade-off: any program can then use ports 69–1023;
  - an `nftables` redirect from 69 to a high port, on the chosen address;
  - ufw or firewalld rules scoped to the device.

  Hopline never runs `sudo`, `pkexec`, `setcap`, `nft` or a firewall tool.
- **`EACCES` on macOS, port below 1024 (B2, OP2).** Main remembers that **it saw `EACCES` for this exact address and port in this attempt**: a single-use token, valid for 2 minutes. The dialog then offers **Listen on all addresses**, with the warning "macOS only allows port 69 on all network interfaces. Only the allowed addresses are answered. Receiving is turned off." Starting with it sends the token back. Main accepts it only if all of these hold:
  - `process.platform` is `darwin`;
  - the port is below 1024;
  - the token matches the bind and port;
  - receiving is off, which main forces.

  The confirmation box says "on all network interfaces". The request socket binds `0.0.0.0`, and every transfer socket binds the chosen address. The choice is never remembered.

  Node's `dgram` cannot read a datagram's destination address. A request that arrived on another interface therefore gets replies from the chosen address, which a strict client drops. This is accepted: the allowlist, not the bind, bounds exposure.
- **Windows.** Port 69 binds. Until the first request arrives, the running view says: "If the device times out, allow Hopline Terminal through Windows Defender Firewall for this network."
- **`EADDRINUSE`.** "Another program is using port 69 on this address (another TFTP server?)." Node's `dgram` can't set `SO_EXCLUSIVEADDRUSE`, so on Windows a program running as the same user could share the port. That is a local attacker, out of scope.

**Still to verify on real systems:**

- macOS: the specific-address `EACCES`, the wildcard success, the firewall prompt;
- Windows: the firewall prompt for a UDP bind;
- Linux: the sysctl, nft and ufw fixes in the guide;
- IOS-XE: whether it ignores a port.

## 5. Access control

### 5.1 Allowlist

- 1–16 IPv4 addresses, in strict dotted-quad form, fixed for the run.
- **Default.** The active tab's peer address (§ 4.1). Otherwise the field is empty, with the hint "The device's address on the TFTP network". A device often sources TFTP from another interface or VRF than the one you reach it on, so this default is only a starting point.
- **Dropped sources.** The running view lists up to 8 distinct dropped source addresses, each with a count. There is no Allow button (cut): the engineer types the address at the next start. The table is bounded: the 9th and later distinct sources only increase the total count. A test sends from 10,000 sources.

### 5.2 The gate comes first (B6)

For every datagram on any socket:

1. Canonicalise the source (§ 5.3). If it is not in the allowlist set, increment `dropped`, record the source in the bounded table and return. Nothing is parsed, nothing is sent, nothing is logged per packet.
2. Only then check the length and parse.

Transfer sockets are `connect()`ed to the peer's `address:port` (the TID), so the kernel discards datagrams from any other source. The code checks the exact `address:port` anyway and drops a mismatch silently. There is no `ERROR 5` (cut). There is also no separate rate limit for unverified transfer sockets (cut): `connect()` already filters them.

### 5.3 Canonical addresses

- An allowlist entry is parsed as four decimal octets, each 0–255, with no leading zeros, and stored as 4 bytes.
- A datagram's source string (`rinfo.address`) is canonicalised as follows:
  - any `%scope` is stripped;
  - IPv4-mapped forms are accepted in any spelling: `::ffff:10.0.0.1`, `::FFFF:a00:1`, `0:0:0:0:0:ffff:10.0.0.1`;
  - any other IPv6 address is "not IPv4", which means drop.

  The 4 bytes are compared, never strings.
- The bind is IPv4 (`udp4`), so mapped forms do not occur in practice. The canonicaliser covers them anyway: the engine tests send each spelling through the gate, and the real-socket test checks the gate on loopback with plain IPv4 (a `udp4` socket never reports a mapped source).

### 5.4 What the allowlist is not

UDP source addresses can be forged. Anyone who can forge an allowlisted address can:

- **read** served files, if they can also see the replies (on-path, or sniffing the same L2 segment);
- **write** a new file in receive mode. They must also guess the transfer socket's ephemeral port, and with a connected socket the forged packets must also carry the device's port.

The guide says so plainly: "Don't put anything in the served folder you wouldn't hand to everyone on that network segment for 15 minutes."

## 6. Files

### 6.1 The folder (B2)

- It is chosen with main's OS dialog. The renderer never sends a path.
- Main remembers the last chosen folder **in memory only** for the app's lifetime. It is not a setting, so it is not in the settings patch schema (B2). The first suggestion is `~/Hopline TFTP`, created by main when the chooser opens for the first time.
- On **every** start, main re-runs these refusals:
  - the filesystem root;
  - the home folder;
  - Hopline's `userData`, anything inside it, and any of its ancestors;
  - a path whose `lstat` is a symlink or junction;
  - a folder whose `ino` is 0 (the identity pin would mean nothing).
- The served list is shown in the dialog and summarised in the confirmation box.

### 6.2 Names: a byte-exact match against a listing (B3)

The host serves a name only if it **equals, byte for byte, an entry of its listing of the folder**. A miss refreshes the listing, at most once per second, and checks again.

Matching against the listing defeats NTFS 8.3 aliases (`PROGRA~1`), case folding (`IMAGE.BIN` against `image.bin`) and Unicode normalisation, because the OS never gets a chance to interpret the name.

An entry is in the listing only if all of these hold:

- `lstat` with `{ bigint: true }` shows a regular file: not a symlink, junction (Node's `lstat` reports junctions as symbolic links), directory, FIFO, socket or device;
- on Windows, it has neither the Hidden, System nor ReparsePoint attribute (§ 6.5);
- it was not received in this run (B8);
- its name passes the validator:
  - printable ASCII `0x21`–`0x7E` plus inner space, at most 128 bytes;
  - no `/ \ : < > " | ? *`;
  - it does not start with `.` and does not contain `..`;
  - it does not end with a space or a dot;
  - its stem is not a Windows reserved device name (`CON`, `PRN`, `AUX`, `NUL`, `COM0-9`, `LPT0-9`, `COM¹²³`, `LPT¹²³`, `CONIN$`, `CONOUT$`, `CLOCK$`), in any case and with any extension;
  - it does not end in `.hopline-part` in any case (B3).

The request's filename may carry **one** leading `/`, which is stripped (`tftp://host//file`). Anything else that is not a listed entry gets `ERROR 1` (file not found). No name is ever rewritten.

A WRQ name must pass the same validator (B3), and must also match no listed entry, compared case-insensitively.

**Property test.** For every name the validator accepts, both `path.posix.join(folder, name)` and `path.win32.join(folder, name)` stay directly inside the folder.

### 6.3 Reading (device fetches a file)

1. The name matches the listing.
2. The folder's identity (`{ bigint: true }` `dev`/`ino`) still matches start. If not, the run stops with "the folder was replaced".
3. Open: `O_RDONLY | O_NOFOLLOW` on POSIX; `O_RDONLY` on Windows, where reparse entries are already excluded by the listing.
4. `fstat` (bigint): a regular file, `nlink` 1, the same `dev` as the folder, and `dev`/`ino` equal to the listing's `lstat`. Any mismatch is refused; this catches a file swapped between listing and open.
5. The size is taken from `fstat`, and the transfer serves at most that many bytes. If the file shrinks mid-transfer (a short read before the expected end), the transfer aborts with `ERROR 0` and is audited `error`. It never serves bytes past the size it announced.

A local attacker who can write to the served folder and race these checks is out of scope.

### 6.4 Writing (device sends a file): opt-in per run

- The checkbox is off by default and is not remembered.
- **Probe (B5).** Only when receiving is requested, main probes the folder before the confirmation box:
  1. Create a random part file with `O_EXCL`.
  2. `link()` it to a second random name.
  3. Assert that a second `link()` onto that existing name fails with `EEXIST`.
  4. Remove both.

  If the probe fails, receiving is unavailable for that folder: "This folder's drive can't receive files safely (FAT, exFAT and many network shares). Choose a folder on a local disk, or turn receiving off." FAT, exFAT and many SMB shares fail it.
- **New files only.**
  - The name must not exist (`lstat` gives `ENOENT`). Otherwise the reply is `ERROR 6`.
  - Data goes to `.hopline-tftp-<32 hex>.hopline-part`, opened `O_CREAT | O_EXCL | O_WRONLY` (plus `O_NOFOLLOW` on POSIX) with mode `0600`.
  - On the last block: `fsync`, then `link(part, final)`, which fails if `final` appeared. Then the part file is unlinked.
  - Nothing is renamed over, truncated or appended.
- **Cleanup (B5).** The part file is deleted on error, timeout, stop or cap. At start, main deletes only names matching `^\.hopline-tftp-[0-9a-f]{32}\.hopline-part$`. SFTP's `name.hopline-part` files are never touched, and a test checks that.
- **Caps** are fixed (cut: adjustable): 256 MB per file, 1 GB per run, and 1 GB of free disk left.
  - A WRQ `tsize` above the cap is refused (`ERROR 3`) before ACK 0.
  - A `tsize` that lies is no help to the sender: the byte count is enforced as data arrives, and crossing a cap aborts with `ERROR 3` and deletes the part file.
- **Never served back in the same run (B8).** Names received in this run are excluded from the listing.
- Received files are never read by Hopline. The window gets the name, the size and a SHA-256.

### 6.5 Windows attributes (B3, B4)

Node exposes no file attributes. On Windows, the host lists hidden, system and reparse-point entries with PowerShell (`powershell.exe -NoProfile -NonInteractive`). The folder path is passed in an environment variable, never in the command text. The script is `Get-ChildItem -LiteralPath $env:HOPLINE_TFTP_DIR -Force` filtered on those three attributes.

If PowerShell fails, the listing is empty: fail closed, nothing is served. The script sets `$ErrorActionPreference='Stop'` (a partial listing is an error) and writes UTF-8 without a BOM; output that starts with a BOM anyway is treated as a failure. These checks run only on Windows, and their tests are marked to run there.

## 7. Policy, read-only mode, audit

### 7.1 Team policy

| Key | Effect |
| --- | --- |
| `disableTftpServer: true` | No TFTP server. The palette entry says "Turned off by your team policy", and main refuses `tftp:start`. |
| `disableTftpReceive: true` | Serve only. The receive checkbox is disabled, with "Managed by policy". |

These keys follow the `disable…` convention (`disableUpdates`, `disableCrashReports`). `PolicyLocks` gains `tftpDisabled` and `tftpReceiveDisabled`.

**B9.** `FAIL_CLOSED` sets both explicitly, rather than relying on the `NO_LOCKS` spread, and a test checks it.

**Rollout.** Older builds reject unknown keys and fail closed. A policy using either key must be deployed only once every machine runs 1.5 or later. The release note says that locked-down fleets should set `disableTftpServer` (OP1).

### 7.2 Read-only mode (OP1, accepted)

Read-only mode does not gate the TFTP server; the policy keys do.

- Read-only mode is "Hopline Terminal sends only read-only commands for you", and it "does not affect what you type yourself, or port forwards".
- A TFTP server sends no command and writes nothing to a device. The device fetches a file only because the engineer typed `copy tftp: …`, which Hopline's guard blocks for anything Hopline sends.
- The counter-case is SFTP upload, which read-only mode refuses. That is Hopline writing to the device.

Gating TFTP on read-only mode would make the main use case need a mode switch. It would also make TFTP impossible under any `readOnly: true` policy, merging two separate controls into one.

### 7.3 Audit

Source `tftp` is added to the `AuditRow['source']` union. The `audit.source` column has no CHECK constraint, so no migration is needed.

| Event | command | kind | decision | host | reason / bytes / duration |
| --- | --- | --- | --- | --- | --- |
| Start | `tftp start 10.20.0.5:69` | `server` | `executed` / `error` (bind error) | bind address | `serve on, receive off; folder <path>; allow 10.20.0.9; 15 min` (adds `all interfaces (macOS port 69)`) |
| Stop | `tftp stop` | `server` | `executed` | bind address | the reason, plus `N transfers; dropped P packets from S addresses (first five)`, and `refused N more requests` past the cap |
| Extend | `tftp extend` | `server` | `executed` | bind address | the new total |
| Transfer | `tftp get <file>` / `tftp put <file>` | `read` / `write` | `executed`, `error`, `cancelled`, `timeout` | client | `sha256 …; blksize N`, or the error; bytes; duration |
| Refused | `tftp get <file>` | `read` / `write` | `refused` | client | `not found`, `invalid name`, `exists`, `too large`, `receiving is off`, `busy` |

- **Sanitising.** File names from the wire and ERROR text from the peer are untrusted. Before they reach the audit row, the window or a CSV, every byte outside `0x20`–`0x7E` becomes `?`, and the text is truncated (names to 128 characters, peer messages to 120). `AuditLog.append` redacts as usual. CSV export already quotes fields. No TFTP cell can start a spreadsheet formula: every field begins with fixed text (`tftp get …`, an address, a fixed reason), and a test sends a name beginning with `=` and checks every field.
- **Flood resistance.** Drops are counted, never one row each. Refusals are capped at 50 rows per run and transfers at 200; the rest are counted into the stop row. Main validates every message from the host with a strict schema and drops a malformed one.

## 8. Robustness

### 8.1 Limits

| Limit | Value |
| --- | --- |
| Concurrent transfers | 8 global, 4 per client address |
| New requests | 10 per second global, 4 per second per client; excess dropped and counted |
| Datagrams on the request socket | 2,000 per second, token bucket; excess dropped before parsing |
| Request packet size | ≤ 512 bytes (RFC 2347) |
| DATA size (receiving) | ≤ negotiated `blksize` + 4, else `ERROR 4` and abort |
| `blksize` | 8–1468. A larger request is answered with 1468 in the OACK. 1468 is a 1500-byte MTU minus the IPv4, UDP and TFTP headers. |
| `tsize` | RRQ `tsize=0` is answered with the size. A WRQ `tsize` is checked against the caps. |
| `timeout` and other options | Ignored, as unknown options are (RFC 2347). A duplicated option name is refused with `ERROR 8`. |
| Retransmit | Fixed: 2 s, at most 5 retransmits per block, then abort |
| Modes | `octet`, case-insensitive. `netascii` and `mail` are refused with `ERROR 0`. |

### 8.2 Amplification

- Replies go only to allowlisted addresses.
- **At most one packet per request before the peer is verified.** Until the client's first valid ACK or DATA, the server never retransmits. Each received request produces exactly one packet. A duplicate request from the same `address:port` for the same file maps to the pending transfer. Duplicates pass the request rate limits first, like any request, and repeat the first packet at most 5 times, so a forged, replayed request can't make the server resend DATA 1 at the datagram rate.
- `blksize` is capped, and there is no `windowsize`.
- The request-rate limits apply.

A stateful fuzz test asserts that packets out ≤ packets in for every peer until it is verified.

### 8.3 Protocol correctness

- **Sorcerer's Apprentice (RFC 1123 § 4.2.3.1).** A duplicate ACK never triggers a send; only the timer resends. A duplicate DATA is ACKed again and not written again.
- **Rollover.** After block 65535 comes 0. As receiver, rollover to 0 or to 1 is accepted. A test runs past 65,536 blocks.
- **Ending.** As receiver, the server keeps the socket for one timeout after the final ACK, to re-ACK a duplicate final block. As sender, an exact multiple of `blksize` ends with an empty DATA block.
- **Errors.** The server never replies to an ERROR. An ERROR from the peer aborts the transfer, and its message is sanitised (§ 7.3).
- **Malformed packets** from an allowlisted source get `ERROR 4`, at most once per source per second. These include an unknown opcode, a missing NUL, an empty field, an odd option count, a bad option value, and DATA or ACK on the request socket. The decoder is a pure function over a `Uint8Array` with explicit bounds checks, and it is fuzzed.
- **Disk errors** map to `ERROR 3` or `ERROR 0` with a generic message. Local paths never go to the device.

## 9. UI

It is restrained and terminal-first (VISUAL-DIRECTION.md), built from existing components: Dialog, Field, Select, Checkbox, Badge and Button.

### 9.1 Where it lives

- **Palette:** **Start TFTP server…** (or **TFTP server** while one runs) and **Stop TFTP server**. There is no default shortcut, and no File menu or Files panel item (cut).
- **Status bar:** the running indicator (§ 9.2).

### 9.2 The dialog

**Before start**, a single column of settings rows:

1. **Address.** A select of IPv4 addresses grouped by interface, preselected from the active tab. A non-loopback choice shows the `warn` badge `network`, as port forwards do.
2. **Port.**
3. **Folder.** The path and **Choose…**, then the served-file list (name and size, scrollable), and "N files are not served" when some are skipped.
4. **Allowed devices.** A comma-separated input, prefilled from the active tab.
5. **Let devices send files to this folder**, off. When on, it shows "New files only, up to 256 MB each".
6. **Stop after.** 5, 15 or 30 minutes, or 1 hour.
7. A copyable example for the active tab's platform (IOS, NX-OS, FortiOS, AOS-CX). Hopline cannot type it: `copy` is deny-listed for anything Hopline sends. For Junos, the note says it does not support TFTP and to use the Files panel.

The footer has **Cancel** and **Start**. A bind error shows inline, with the macOS option when main offers it.

**Running view:**

- a header (address, folder, time left);
- the transfers (direction, file, client, bytes, state);
- **Not allowed** (dropped sources with counts);
- the footer: **Extend 15 min**, **Stop server** and **Close**.

**Status bar.** A quiet item, `TFTP 10.20.0.5:69 · 12:41`.

- It adds `· 1 transfer` while transfers run, and `· N dropped` when anything was dropped.
- It uses the `warn` colour in the last minute.
- Clicking it opens the running view.
- Its accessible name spells out the address, the port and the minutes left.

When the server stops, the item disappears and a toast gives the reason.

### 9.3 Not in v1 (cut or deferred)

Each is noted in docs/BACKLOG.md:

- IPv6;
- `windowsize` and the RFC 2349 `timeout` option;
- netascii;
- subfolders;
- changing the allowlist or the modes mid-run, and a one-click Allow;
- adjustable caps;
- in-dialog fix snippets;
- the File menu, the Files panel entry, a keybinding and notifications;
- more than one server;
- any saved TFTP configuration.

## 10. Code layout and tests

**Layout:**

- `packages/transports/src/tftp/`:
  - `packet.ts`: codec;
  - `names.ts`: validator, reserved names;
  - `addr.ts`: canonical IPv4;
  - `engine.ts`: the protocol engine over injected sockets, clock and files; pure.
- `apps/desktop/src/tftp-host/`:
  - `runtime.ts`: lifetime, heartbeat, the link to main;
  - `files.ts`: listing, open checks, part files;
  - `index.ts`: Electron entry.
- `apps/desktop/src/main/tftp/service.ts`: policy, confirmation, folder checks, spawn, watchdog, audit, power hooks.
- IPC schemas in `main/ipc/schemas.ts`; handlers in `main/ipc/tftp.ts`.

**Unit and integration (vitest):**

- codec round trips and a random-bytes fuzz;
- the name validator table, plus the posix and win32 containment property;
- canonical addresses, including v4-mapped spellings;
- engine: options, rollover, Sorcerer's Apprentice, no retransmit before verification, retransmit limits, rate and concurrency limits;
- stateful engine fuzz. Invariants:
  - the engine only asks the file layer for names that came in a request (the file layer's own tests check every path it touches is `join(folder, listed name)`);
  - packets out ≤ packets in before verification;
  - nothing is ever sent to a non-allowlisted address;
- lying `tsize`; a file truncated or swapped mid-serve; B8;
- the dropped-source table bounded under 10,000 sources;
- real-socket gate on `127.0.0.1`: a non-allowlisted source gets zero datagrams;
- after stop, deadline and each trigger, the port can be bound again;
- clock jump and resume without suspend;
- the host process exits when its parent is SIGKILLed (a real child process);
- part-file cleanup spares SFTP part files; the link probe;
- IPC abuse:
  - a path field;
  - receive under `disableTftpReceive`;
  - wildcard off darwin, or without the token;
  - an unowned tab for `peer`;
  - extend past 120 minutes;
  - a second start;
  - start without the native confirmation;
- `FAIL_CLOSED` locks;
- `tftp-host` env has no secrets;
- sanitising of refused names and peer ERROR text through the audit, the CSV and window events.

**Windows- and macOS-only tests**, marked with `it.runIf` on those platforms:

- Windows: hidden, system and reparse-point exclusion;
- Windows: an 8.3 alias or a case-folded request is refused;
- Windows: the listing fails closed when PowerShell can't answer;
- Windows: a junction as the folder is refused;
- macOS: a case-folded request on a case-insensitive APFS volume is refused.

**Simulator.** IOS gets a TFTP client:

- `copy tftp://<host>[:<port>]/<file> flash:`, and `copy flash:<file>` or `copy running-config` to `tftp://<host>[:<port>]/<file>`, to loopback addresses only (anything else times out, as before);
- IOS-style output (`Accessing tftp://…`, `!!!`, `[OK - n bytes]`, `%Error opening … (Timed out)` or `(No such file or directory)`).

The `:port` form is a simulator convenience; real IOS uses 69.

**E2E (Playwright, simulator):**

- start on loopback with port 0, through the stubbed native confirmation;
- a cancelled confirmation starts nothing, and a second start is refused;
- the sim IOS `copy tftp:` gets the file;
- receiving: `copy running-config tftp:` lands in the folder (mode 0600 and the refusal of an existing name are covered by the file-layer tests on real folders);
- the status bar shows the countdown and opens the running view with both transfers, and Stop works;
- the audit log has the start, both transfers and the stop.

## 11. Docs

- New section "TFTP server" in `docs/guide/connections.md`, with:
  - the workflow;
  - device commands;
  - the port-69 fixes per OS (sysctl, nftables, ufw, firewalld, Windows Firewall, macOS);
  - the warning in § 5.4.
- `docs/guide/safety-and-audit.md`: the `tftp` source, and the read-only mode sentence.
- `docs/POLICY.md` and `docs/guide/team-policy.md`: both keys, an example, the rollout line.
- `docs/ARCHITECTURE.md`: § 2.5, the § 3 namespace, the § 5.1 rows, the testing table.
- `SECURITY.md`: § 12.
- `docs/BACKLOG.md`: the § 9.3 list.

## 12. Threat-model additions

**ARCHITECTURE § 5.1:**

| Asset | Threats | Controls |
| --- | --- | --- |
| Local files | A remote name escaping the served folder (`..`, absolute, `\`, ADS, reserved names, 8.3 aliases, case folding); a link in the folder; overwriting; disk exhaustion | A folder chosen in main's OS dialog and re-checked each start. Byte-exact match against a listing of regular, non-hidden, non-reparse files. `O_NOFOLLOW` and bigint identity checks. Opt-in receiving: `O_EXCL` part files, `link()` commit (probed), 0600, fixed caps, free-space floor. Never served back in the same run. |
| This machine on the network | An unauthenticated UDP listener: scanning, parser bugs, floods, a listener left running | Off unless started through a main-owned native confirmation. One listed IPv4 address (wildcard only in the main-derived macOS case, serve-only). A byte-level allowlist gate before parsing. Connected transfer sockets. A fuzzed parser in a separate process with a minimal environment and no secrets. Rate and concurrency limits. A monotonic time box in two processes, plus a wall-clock check. Stop on sleep, resume, lock, vault lock, last window and quit. The host dies with its parent. |
| Other hosts (reflection) | Forged requests aimed at a victim | Replies only to allowlisted addresses. At most one packet per request before verification. `blksize` ≤ 1468. Request rate limits. |
| Served file contents | Disclosure to someone forging an allowlisted source who can see the replies | Inherent to TFTP and documented. The listing is shown before start and in the confirmation. The time box. |
| Audit and window | A flood filling the append-only log; hostile names or ERROR text | Drops aggregated; refusals capped at 50 and transfer rows at 200 per run; wire text sanitised to printable ASCII and truncated. |

**SECURITY.md:**

- Promise 6 gains "…and files you serve with the TFTP server, only while it runs and only to the addresses you allowed."
- A new promise 7: "**The TFTP server is off unless you start it.**"
- In-scope examples:
  - reading or writing outside the folder;
  - overwriting a file;
  - any reply to a non-allowlisted address;
  - a server answering after Stop, its deadline (plus grace), sleep, lock or quit;
  - a server started without the native confirmation;
  - a policy that disables it but doesn't.
- Out of scope: forging an allowlisted address within what § 5.4 describes, and local users who can write to the served folder.
