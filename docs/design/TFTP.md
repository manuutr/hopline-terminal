# TFTP server (1.5)

A built-in TFTP server lets an engineer on the bench do two things. They can let a device fetch a firmware image or a configuration from a folder on their machine. They can also let a device send a configuration, a crash file or a `show tech` into that folder. The server is local, ad hoc and on demand. It runs only while the engineer has it open, for a bounded time, for addresses the engineer names. It is not a TFTP service for the estate: no saved servers, no auto-start, nothing for other engineers (the NetworkBricks boundary).

It is the riskiest feature in the release: an unauthenticated UDP listener that reads and writes local files. Every decision below starts from that.

Protocols: RFC 1350 (TFTP), RFC 2347 (option extension), RFC 2348 (`blksize`), RFC 2349 (`timeout`, `tsize`). RFC 7440 (`windowsize`) is not in the first version (§ 9.4).

This is the phase 1 design note. Nothing here is implemented yet. Where a fact could not be verified from a primary source, it says so, and § 4.4 lists what phase 2 checks on real systems.

## 1. Summary of decisions

| # | Decision |
| --- | --- |
| T1 | A dedicated `utilityProcess` (`tftp-host`), spawned at start and killed at stop. It holds no secrets. Main is the policy point and runs a watchdog. |
| T2 | One server at a time. It starts only by an explicit action, for a time box (default 15 min, max 60, extendable), with a countdown in the status bar. It stops on quit, sleep, screen lock, vault lock, a policy that forbids it, a process exit and the deadline. Nothing restores it. |
| T3 | It binds one address that the user picks from the machine's live interface list. Main matches the choice against that list, so a wildcard is impossible by construction. The single exception is an explicit, warned macOS fallback for port 69 (§ 4.4). |
| T4 | Port 69 by default. Hopline never escalates privileges. When 69 is refused, the dialog shows the OS-specific fix and offers a high port for devices that accept one. |
| T5 | A per-run allowlist of single IP addresses. The default is the active tab's peer address when the connection is direct. The allowlist check runs on the datagram's source address before any byte of it is parsed. Everything else is dropped silently and counted. |
| T6 | One flat folder per run, chosen in main's OS dialog. Serving is on and receiving is off by default. Receiving is per-run opt-in: new files only, size-capped, mode 0600. Names are validated and rejected, never rewritten. No subfolders, no symlinks, no hidden files. |
| T7 | Team policy keys `disableTftpServer` and `disableTftpReceive` (booleans, like `disableUpdates`). Read-only mode does not gate the TFTP server (§ 7.2). |
| T8 | Audit source `tftp`: start, stop, allowlist changes, extensions and each transfer. Drops and floods are counted into the stop row, never one row per packet. No migration is needed (§ 7.3). |
| T9 | `blksize` is capped at 1468 on IPv4 and 1448 on IPv6, and `timeout` is accepted within 1–30 s. Block numbers roll over to 0. The first packet to a new peer is never retransmitted by the server. Duplicate ACKs never trigger a send (Sorcerer's Apprentice). |
| T10 | Neither the assistant nor fleet has a tool for it. The device-side `copy … tftp:` stays deny-listed for anything Hopline sends; the engineer types it. |

## 2. Process placement

### 2.1 Options

| Option | For | Against |
| --- | --- | --- |
| Main | Simplest. Main already owns local files (§ 2.4 of ARCHITECTURE). | A UDP flood or a parser hang lands on the thread that serves IPC and the UI, and on the process that holds the vault key, the verdict HMAC key and the API keys. This is exactly what ARCHITECTURE § 2 decision D1 moved transports away from. |
| Session host | It already owns "all network I/O". | It holds the verdict HMAC secret and every device session. A flood would starve terminal I/O for every tab. File bytes would still have to come from main over the `xfer` stream. |
| **Dedicated `tftp-host` utilityProcess** | It holds no secrets and no device sessions. A flood or a crash takes down only the TFTP server. Killing the process is a stop nobody can argue with. Its lifetime equals the run's. | One more process (~30 MB) while a server runs, and a small control protocol. |

**Decision T1: a dedicated `tftp-host` utilityProcess**, spawned by main on start and killed on stop. Entry point `src/tftp-host/index.ts`; the pure protocol lives in `packages/transports/src/tftp/` (§ 10).

### 2.2 Who opens files

ARCHITECTURE § 2.4 says "main owns every local file" and streams SFTP bytes through main. TFTP is an exception, on purpose:

- TFTP is lock-step. Every block is one datagram and one ACK, each at most 1468 bytes, so a 1 GB image is about 730,000 round trips. Relaying each block over IPC to main would put packet-rate work back on main's thread, coupled to an unauthenticated sender. That is the coupling T1 removes.
- The bug class that matters here is a logic error (a path that escapes the folder), not memory corruption: the parser is TypeScript. A logic error is equally dangerous whichever process opens the file. So the guard against it is one pure, heavily tested validator (`tftp/names.ts`), used in `tftp-host`, with main checking the folder once at start.
- What isolation buys is crash and flood containment, and a process with nothing worth stealing in memory.

Bounds on the exception:

- Main resolves the folder with `realpath` at start and sends the resolved path plus its `dev` and `ino`.
- `tftp-host` opens only `join(folder, name)`, where `name` has passed the validator (§ 6.2). It re-checks the folder's `dev`/`ino` before each open.
- It never receives any other path and has no IPC channel that takes one.

**Accepted limit.** A utilityProcess is not OS-sandboxed: it has the user's file access. A remote code execution in it would be user-level code execution. The mitigations are a memory-safe language, the allowlist gate in front of the parser (§ 5.2) and the time box. This goes into the threat model (§ 12).

### 2.3 Control protocol (main ↔ tftp-host)

It runs over the utilityProcess `MessagePort` and is validated with zod on both sides.

- `start {bind: {address, scopeId?}, port, wildcardFallback, allow: string[], folder: {path, dev, ino}, serve, receive, maxFileBytes, maxRunBytes, deadline, limits}` → `started {port}` or `error {code: 'EACCES'|'EADDRINUSE'|'EADDRNOTAVAIL'|…}`
- `allow {add|remove, address}`, `mode {serve, receive}` (read when policy or the user narrows the run mid-run), `extend {deadline}`, `stop`
- Events up, throttled to 4/s per transfer: `transfer {id, dir, client, file, bytes, total?, state}`, `drop {count, sources}` (aggregated, at most 1/s), `refused {client, file?, code}` (rate-limited, § 7.3), `stopped {reason}`.

## 3. Lifecycle

- **Start** comes only from the dialog's **Start** button, or the palette's **Start TFTP server…**, which opens the dialog. There is no auto-start, no restore after restart, no saved server on a session, and nothing in snippets, the button bar, the assistant or fleet.
- **One at a time.** Main refuses a second `start` while a run exists, and the UI shows the running server instead.
- **Time box.** Choices are 5, 15 (default), 30 and 60 minutes. **Extend 15 min** is available while running, and a run can never total more than 120 minutes. Each extension is audited.
- **Deadline.** At the deadline the server stops accepting new requests. A transfer already in flight may finish, for at most 30 minutes past the deadline. Firmware images over a slow management link take time, and cutting them off at block 400,000 helps no one. The status bar then says "TFTP finishing 1 transfer" in place of the countdown, and **Stop** still ends it at once. Two layers enforce the deadline:
  1. `tftp-host` runs its own timer.
  2. Main kills the process at `deadline + 30 min + 5 s`, or at `deadline + 5 s` when no transfer is active.
- **Stop** comes in two strengths:
  - **Immediate** (abort everything, kill the process) on the user's **Stop**, quit, sleep and shutdown. A sleeping machine drops its network anyway.
  - **Wind-down** (no new requests; in-flight transfers finish within the same 30-minute grace as the deadline) on screen lock, vault lock and the Linux idle-locked check. The reason to stop there is that the engineer walked away, so nothing new should start, but cutting an image transfer that is 80 % done helps no one. One consequence is stated in the guide: the vault's idle auto-lock (default in master-password mode) can fire during a long transfer with no keyboard input. The transfer then completes, but the server ends with it, and a second device in the queue needs a new start.

  The triggers are:
  - the user's **Stop**;
  - app quit (`before-quit`; a utilityProcess also dies with the app);
  - `powerMonitor` `suspend`, `lock-screen` and `shutdown`;
  - the vault locking (`vault.on('change')` with `locked`);
  - the Linux idle check reporting `locked` (Linux has no lock-screen event; reuse the auto-lock tick's `getSystemIdleState`);
  - `tftp-host` exiting unexpectedly (audited as `error`, "server process exited").

  The sleep and screen-lock hooks are wired directly, not only through the vault, because a keychain-mode vault never locks (`Vault.lock()` is a no-op outside master-password mode). Nothing restarts it after wake.
- **The tab closing does not stop the server.** Allowlist entries are addresses, not tabs, and an engineer often closes a tab while the device reloads. The status bar keeps the run visible, and the countdown still applies.
- **Host (session-host) restart** does not affect `tftp-host`.

## 4. Binding and port

### 4.1 Address selection

- Main lists interfaces with `os.networkInterfaces()`, including loopback (useful for containerlab or GNS3 on the same machine, and for the e2e test). The dialog shows one row per address, grouped by interface: `eth0 · 10.20.0.5/24`. The renderer sends back `{iface, address}`. Main finds that exact pair in a fresh `os.networkInterfaces()` and refuses anything else. So `0.0.0.0`, `::`, a name or any other spelling of "every interface" can never be requested: it is not in the list.
- **Preselection.** The session host knows the tab's socket. A new control message `peer {tabId}` returns `{remoteAddress, localAddress, direct}`, where `direct` is false for a jump chain, a proxy or a serial or console tab. When `direct`, the preselected bind address is the socket's `localAddress`, which is the address the OS already uses to reach that device. A route-table lookup would be a guess; the local address is a fact. Otherwise nothing is preselected and the user picks.
- **IPv4 and IPv6.** Either family is supported, one address per run. IPv6 link-local (`fe80::/10`) is supported with the interface's `scopeid` from `os.networkInterfaces()` (bound as `fe80::…%eth0`). This does not go through `transports/bind.ts`, which rejects `%` on purpose for forwards: the address is chosen from the list, not parsed from text. Allowlist entries must be the same family as the bind. IPv4-mapped IPv6 sources are normalised to IPv4 before comparison.

### 4.2 Port 69 and privileges: the facts

| Platform | Binding UDP 69 as a normal user | Source | Confidence |
| --- | --- | --- | --- |
| Linux | Refused (`EACCES`) unless the process has `CAP_NET_BIND_SERVICE` or `net.ipv4.ip_unprivileged_port_start` ≤ 69. The sysctl exists since kernel 4.11, is per network namespace, covers IPv6 too, and defaults to 1024. File capabilities (`setcap`) do not work on an AppImage, which runs from a `nosuid` FUSE mount. | Kernel docs (`ip-sysctl`) and capabilities(7), from knowledge | High; phase 2 confirms on Ubuntu and Fedora |
| macOS | Since Mojave (10.14) a normal user may bind ports below 1024 **on the wildcard address**. Binding a **specific** address below 1024 still returns `EACCES`, reported as still true on macOS 26 beta. Apple never documented either behaviour; a DTS engineer confirmed the first one was intentional. | [Apple developer forums thread 674179](https://developer.apple.com/forums/thread/674179) | Medium: forum reports, one contradictory. Phase 2 tests on the release Mac. |
| macOS | The Application Firewall, when on, may ask once to "accept incoming network connections" for the signed app. Local Network privacy (macOS 15+) applies to talking to LAN hosts, which Hopline already does for SSH. | Platform knowledge | Medium; phase 2 checks |
| Windows | No privileged ports: 69 binds without admin. Windows Defender Firewall shows a "Windows Security Alert" the first time the app listens. Adding the rule needs admin rights. If the user cancels, or has no admin rights, inbound datagrams are dropped silently by the OS. | Platform knowledge | High for the port; medium for exactly when the prompt fires for UDP. Phase 2 checks. |

### 4.3 What device CLIs can target

| Platform | TFTP URL and port | Source | Confidence |
| --- | --- | --- | --- |
| Cisco IOS / IOS-XE | `tftp:[[//location]/directory]/filename`. No port in the documented syntax; community reports say a port is ignored and 69 is used. | IOS Configuration Fundamentals reference (file system prefixes), Cisco community threads | Medium: no current IOS-XE page states it either way. Treat as 69 only. |
| Cisco NX-OS | `copy tftp://host/file bootflash: vrf management`. No port found in any example. | Cisco community; NX-API docs | Low to medium. Treat as 69 only. |
| Junos | `file copy` documents scp, ftp, http(s) and sftp URLs. **tftp is not listed.** A community answer says `file copy` cannot use TFTP. | [Junos URL formats](https://networkingdocs.hpe.com/documentation/us/en/software/junos/junos-overview/topics/concept/junos-software-formats-filenames-urls.html) | High that `file copy tftp://` is not a documented path. The guide will say to use SCP/SFTP for Junos, which Hopline's Files panel already does. |
| FortiOS | `execute restore image tftp <file> <server>` and `execute backup config tftp …`. The FTP variants document `[:port]`; the TFTP variants do not. | FortiOS 7.4 CLI reference (`execute restore`) | High: 69 only |
| AOS-CX | `tftp://<IP>[:<PORT-NUM>][;blocksize=<VAL>]/<FILE>`, with `vrf <name>`. | [AOS-CX 10.14 `copy <REMOTE-URL>`](https://arubanetworking.hpe.com/techdocs/AOS-CX/10.14/HTML/fundamentals_8400/Content/Chp_Cfg_FW_mgt/FW_mgt_cmds/cop-rem-url.htm) | High: a port works |
| Arista EOS, IOS-XR, others | Not verified. | — | Unknown; phase 2 lists what it learns in the guide |

**Consequence.** The common Cisco and Fortinet case needs port 69. A high port is a real option only for some platforms (AOS-CX at least). So the fallback can't be "just use 6969".

### 4.4 The fallback

The default port is 69. The dialog has a port field (1–65535, and 0 only in test builds). When the bind fails:

- **Linux, `EACCES`.** The run does not start. The dialog says "Linux only lets privileged programs use port 69." It offers three ways out, each copyable and none run by Hopline:
  1. **Use port 6969 instead**, one click, with the note "works with devices that accept a port in the URL (AOS-CX); Cisco IOS and FortiOS always use 69".
  2. Let unprivileged programs use low ports until reboot: `sudo sysctl net.ipv4.ip_unprivileged_port_start=69`. The note says this lets any program on this machine use ports 69–1023.
  3. Redirect 69 to 6969 on the chosen address with nftables: a one-rule `nft` snippet with the address filled in, and the matching delete command. The server then listens on 6969 while devices use 69. TFTP replies come from per-transfer ports anyway, so the redirect only rewrites the first request.

  Hopline never runs `sudo`, `pkexec`, `setcap` or `nft`, and never asks for a password: privilege escalation from a terminal app is a larger risk than the feature.
- **macOS, `EACCES` on a specific address below 1024.** The dialog offers **Listen on all addresses for port 69**, an explicit checkbox with the warning "macOS only allows port 69 on all network interfaces. Only the allowed addresses below are answered." With it:
  - the request socket binds the wildcard of the chosen family;
  - every per-transfer socket still binds the chosen address on an ephemeral port, so replies come from that address;
  - the allowlist is unchanged.

  Node's `dgram` cannot read the datagram's destination address (no `IP_PKTINFO`). A request that arrived on another interface therefore gets replies from the chosen address, and a strict client drops them. This is accepted, because the allowlist, not the bind, is what bounds exposure. The start audit row says `all addresses (macOS port 69)`. This is the only wildcard bind in the feature, and it is never the default.
- **Linux host firewall.** ufw and firewalld usually drop unsolicited inbound UDP, so a device's first request never arrives. Only the listening port needs opening. Each transfer's replies leave from an ephemeral port first, so the device's ACKs or DATA back to it match conntrack as established. When nothing arrives within 20 s, the running view shows the copyable fixes. They are scoped to the device and the address, and Hopline never runs them:
  - `sudo ufw allow from <device> to <address> port 69 proto udp`
  - `sudo firewall-cmd --add-rich-rule='rule family=ipv4 source address=<device> port port=69 protocol=udp accept'`, not permanent, with the matching remove command
- **Windows.** Port 69 binds. The dialog shows, until the first request arrives: "If the device times out, allow Hopline Terminal through Windows Defender Firewall for this network." Hopline does not add a firewall rule itself.
- **`EADDRINUSE`.** "Another program is using port 69 on this address (a TFTP server such as tftpd64 or tftp-hpa?)." The dialog offers 6969. Node's `dgram` cannot set `SO_EXCLUSIVEADDRUSE` (its `exclusive` option is about cluster workers), so on Windows another program running as the same user could share the port. That is a local attacker, out of scope.

Phase 2 verifies on real systems: Linux `EACCES`, the sysctl fix, the nft redirect and the ufw rule (Ubuntu 24.04 in WSL and native); the macOS specific-address `EACCES`, the wildcard success and the firewall prompt (release Mac); the Windows firewall prompt for a UDP bind; IOS-XE ignoring a port, if a lab device is reachable. Any change goes into this note and the guide.

## 5. Access control

### 5.1 Allowlist

- Entries are single IPv4 or IPv6 literals. No names, no prefixes, at most 16, and at least 1 to start.
- **Default.** The active tab's `remoteAddress` when `direct` (§ 4.1). For a serial or console tab, a jump chain or a proxy, the field starts empty with the hint "The device's address on the TFTP network". The device often sources TFTP from another interface or VRF than the one you SSH to (`ip tftp source-interface`, `vrf management`), so the default is a starting point, not a promise.
- **Dropped sources are shown.** The running view lists the last eight distinct dropped source addresses, each with a count and an **Allow** button. This is how the source-interface mismatch gets fixed in one click. **Allow** is a deliberate user action and is audited. The 9th and later distinct sources are only counted.
- Adding or removing an address mid-run takes effect at once; removing one also aborts its transfers.

### 5.2 The gate comes first

For every datagram on any socket:

1. Look up the source address (after normalising IPv4-mapped) in the allowlist set. If it is not there, increment `dropped`, record the source in the bounded table and return. Nothing is parsed, nothing is sent, no log line is written per packet.
2. Only then check the length and parse.

The same holds on per-transfer sockets. There the expected peer is one exact `address:port` (the TID). A datagram from an allowlisted address on another port gets an `ERROR 5` (unknown transfer ID), as RFC 1350 asks. A datagram from a non-allowlisted address is dropped without reply.

So option negotiation, error replies and every parser path are reachable only from allowlisted addresses.

### 5.3 What the allowlist is not

UDP source addresses can be forged. Anyone who can forge an allowlisted address can do two things:

- **Read** served files. They only receive the data if they are on the path to that address, or on the same L2 segment and able to sniff it.
- **Write** a new file in receive mode. Blind writing also needs our server's ephemeral TID port. That port is random (OS-chosen), but a determined sender on the LAN can brute-force it.

The guide says so in plain words. The bounds are: one folder, receiving off by default, new files only, size caps, the time box and the visible countdown. "Don't put anything in the served folder you wouldn't hand to everyone on that network segment for 15 minutes."

## 6. Files

### 6.1 The folder

- It is chosen with main's OS folder dialog (`dialog.showOpenDialog`, `openDirectory`, `createDirectory`). The renderer never sends a path; it can ask for "the folder used last time", which main keeps in settings (`tftp.folder`). The first suggestion is a new, empty `~/Hopline TFTP`, created by main on first use.
- Main refuses:
  - the filesystem root;
  - the home folder itself;
  - Hopline's `userData` folder, anything inside it, and any ancestor of it;
  - any folder that is a symlink (refused after `realpath`, comparing it with the given path's `lstat`).
- **Served files are listed** in the dialog before start and while running: every regular, non-hidden file whose name passes § 6.2, with its size. So the engineer sees exactly what is exposed. Files that are skipped are counted, for example "3 files are not served (hidden, symlinked or unsupported names)".
- The folder is flat. Subfolders are neither served nor listed.
- **File systems without hard links or stable file IDs.** FAT and exFAT USB sticks and many SMB shares refuse `link()` (`EPERM`, `ENOTSUP`). At start, main probes the folder by creating a `.hopline-part` file with `O_EXCL`, trying `link()` and removing both.
  - If the probe fails, **receiving is unavailable for that folder**, with the message "This folder's file system can't guarantee that no file is overwritten (a USB stick or network share?). Choose a folder on this computer's disk." Serving still works. There is no fallback to `rename()`, because `rename()` replaces silently.
  - The `dev`/`ino` pin (§ 6.3) uses whatever `stat` reports. If the folder's `ino` is 0, which can happen on some Windows network file systems, serving from it is refused too, because the pin would mean nothing.

### 6.2 Names: validate, reject, never rewrite

A TFTP filename is untrusted bytes. `safeLocalName` (used for SFTP downloads) is the wrong tool, because it rewrites names to something safe. For a server, rewriting would make a request for `../x` serve `x`. So `tftp/names.ts` validates and either accepts the name unchanged or rejects it with `ERROR 2` (access violation). It shares only the reserved-name table with `main/files/paths.ts`, moved to a shared pure module.

A name is accepted only if:

- the request's filename field is at most 255 bytes and NUL-terminated;
- after removing **one** optional leading `/`, it is a single component: no `/` or `\` anywhere;
- it is printable ASCII (`0x21`–`0x7E` plus inner space); there are no control characters and no bytes ≥ `0x80` (devices send ASCII; this closes the Unicode-normalisation and bidi games);
- it does not start with `.` (hidden files, `.`, `..`) and does not contain `..`;
- it does not end with a space or a dot (Windows strips them, which would make `CON.` into `CON`);
- it contains none of `: < > " | ? *` (`:` closes NTFS alternate data streams and drive letters);
- its stem is not a Windows reserved device name (`CON`, `PRN`, `AUX`, `NUL`, `COM0-9`, `LPT0-9`, `COM¹²³`/`LPT¹²³`, `CONIN$`, `CONOUT$`, `CLOCK$`), in any case and with any extension. This applies on every OS, so Linux tests cover it;
- it does not end in `.hopline-part`;
- it is at most 128 bytes.

Device habits this keeps working: `tftp://10.0.0.5/c9300.bin` sends `c9300.bin`, and `tftp://10.0.0.5//c9300.bin` sends `/c9300.bin`. Both work. `tftpboot/c9300.bin` is refused. The error text says "Hopline serves one flat folder: use the file name only".

### 6.3 Reading (device fetches a file)

1. Validate the name. `lstat(join(folder, name))` must be a regular file: not a symlink, not a directory, FIFO, socket or device.
2. Open with `O_RDONLY | O_NOFOLLOW` (POSIX). On Windows, `O_NOFOLLOW` does not exist, so `lstat` first, then open, then `fstat`, and compare `dev`/`ino`.
3. `fstat` must again show a regular file. `nlink` must be 1: a hard link to a file elsewhere is refused. `dev` must equal the folder's `dev`.
4. Before each open, the folder's `dev`/`ino` is checked against the value captured at start. If it changed, the run stops: "the folder was replaced".

A local attacker who can write to the served folder and race these checks is out of scope, as everywhere else in SECURITY.md. The checks are there for honest mistakes (a symlink to `~/.ssh` dropped in the folder) and for remote names.

### 6.4 Writing (device sends a file): opt-in per run

- The **Let devices send files to this folder** checkbox is off by default and is not remembered between runs.
- **New files only.**
  - The name must not exist: `lstat` shows `ENOENT`. Otherwise the reply is `ERROR 6` (file already exists).
  - Data goes to `name.<random>.hopline-part`, opened `O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW` with mode `0600`. The file may be a config with secrets, so it is not world-readable.
  - On the last block, the part file is `fsync`ed and committed with `link(part, final)`, which fails if `final` appeared meanwhile. Then the part file is unlinked.
  - Nothing is ever renamed over, truncated or appended to.
  - The part file is deleted on error, timeout, stop or the size cap. At start, part files left by a crash are deleted, but only names matching the exact pattern.
- **Caps.** Defaults are 256 MB per file and 1 GB per run, both adjustable in the dialog up to 4 GB and 8 GB. The disk must also keep 1 GB free.
  - If `tsize` is in the WRQ, it is checked before the first ACK, and the request is refused with `ERROR 3` (disk full or allocation exceeded).
  - Without `tsize`, the transfer is aborted with `ERROR 3` when it crosses the cap, and the part file is deleted.
- Two devices can't write the same name: `O_EXCL` on the part file plus `link()` on the final name settle it.
- A received file becomes servable to allowlisted clients when serving is on. That is fine: it is the same folder, the same people and the same run.
- Received files are never read by Hopline: no preview, no model, no parse. The window gets name, size and SHA-256 only.

## 7. Policy, read-only mode, audit

### 7.1 Team policy

Two new keys follow the existing `disable…` convention (`disableUpdates`, `disableCrashReports`):

| Key | Effect |
| --- | --- |
| `disableTftpServer: true` | No TFTP server. The palette entry, the File menu item and the Files panel item show "Turned off by your team policy". Main refuses `tftp:start`. |
| `disableTftpReceive: true` | Devices can fetch files, but can't send any. The receive checkbox is disabled, with "Managed by policy". |

Absent or `false` leaves the choice to the user, and receiving stays opt-in per run. An enum (`tftpServer: "off" | "serve" | "serve-and-receive"`) was considered. It reads better, but breaks the convention that a policy only ever takes something away with a `disable…` boolean.

An **invalid policy fails closed with both set**, alongside the existing fail-closed locks. `PolicyLocks` gains `tftpDisabled` and `tftpReceiveDisabled`, both `false` in `NO_LOCKS`. Main enforces them at start. It also enforces them when it builds the `start` message: `receive` is forced false when receiving is disabled.

Docs to update in phase 2:

- **docs/POLICY.md**: both keys in the table, and `"disableTftpServer": true` in the locked-down example.
- **docs/guide/team-policy.md**: table rows.
- **Rollout line.** Older builds reject unknown keys and fail closed: read-only locked on, assistant off. So a policy file that uses either key must only be deployed once every machine runs 1.5 or later.

### 7.2 Read-only mode

**Decision: read-only mode does not gate the TFTP server.** The team policy key does.

- Read-only mode is defined as "Hopline Terminal sends only read-only commands for you". It "does not affect what you type yourself, or port forwards". A TFTP server sends no command and writes nothing to a device. A device fetches a file only because the engineer typed `copy tftp: …`, and Hopline's guard blocks that command for anything Hopline sends (`copy` and `tftp:` targets are deny-listed). The TFTP server is a local listener, like a port forward.
- **The counter-case is SFTP upload,** which read-only mode refuses. The difference is who writes to the device. An SFTP upload is Hopline writing to the device. Serving over TFTP is the device reading, at the engineer's typed request. Gating TFTP on read-only mode would also make the main use case (firmware on the bench) need a mode switch for the default user. Worse, it would make TFTP impossible on every machine whose policy sets `readOnly: true`, merging two separate controls into one. An administrator who wants no TFTP says so with `disableTftpServer: true`.
- **Consequence, stated in the guide:** with read-only mode on, devices can still fetch files you serve and send files to you, and Hopline still never sends a device command for you.

Combined with policy:

| `readOnly` | `disableTftpServer` | `disableTftpReceive` | Result |
| --- | --- | --- | --- |
| any | absent / `false` | absent / `false` | Serve and receive available (receive opt-in) |
| any | absent / `false` | `true` | Serve only |
| any | `true` | any | No server |
| invalid policy | — | — | No server (fail closed) |

### 7.3 Audit

Source `tftp`, added to the `AuditRow['source']` union. The `audit.source` column has no CHECK constraint (`main/db/index.ts`), so **no migration**. Rows use the existing columns:

| Event | command | kind | decision | host | reason / bytes / duration |
| --- | --- | --- | --- | --- | --- |
| Start | `tftp start 10.20.0.5:69` | `server` | `executed` (or `error` with the bind error) | bind address | `serve on, receive off; folder /home/u/Hopline TFTP; allow 10.20.0.9; 15 min` (adds `all addresses (macOS port 69)` when used) |
| Stop | `tftp stop` | `server` | `executed` | bind address | the reason (`user`, `deadline`, `sleep`, `screen locked`, `vault locked`, `quit`, `process exited`), plus `3 transfers; dropped 41 packets from 2 addresses (10.9.9.9, …)`, and `refused N more requests` if the cap was hit |
| Allowlist change | `tftp allow 10.20.1.9` / `tftp disallow …` | `server` | `executed` | bind address | `from the dropped list` / `typed` |
| Extend | `tftp extend` | `server` | `executed` | bind address | new deadline |
| Transfer | `tftp get c9300.bin` (device fetched) / `tftp put crash.txt` (device sent) | `read` / `write` | `executed`, `error`, `cancelled` (stop), `timeout` | client address | `sha256 …; blksize 1468; tsize yes`; bytes; duration |
| Refused request | `tftp get ../x` (redacted, truncated to 160) | `read` / `write` | `refused` | client address | `invalid name` / `not found` / `exists` / `too large` / `receiving is off` |

- `sessionId` and `sessionName` are those of the tab active at start, or `(none)`. `approver` is the OS user for start, stop, allow and extend.
- **Flood resistance.** The table is append-only, so it must not be a DoS target.
  - Dropped packets are never one row each; they are counted into the stop row.
  - Refused requests from allowlisted clients are audited up to 50 per run. After that they are only counted into the stop row.
  - Transfer rows are bounded by the concurrency and rate limits in § 8.
- Filenames go through `redact()` like every other command, which `AuditLog.append` already does.

## 8. Robustness

### 8.1 Limits

| Limit | Value |
| --- | --- |
| Concurrent transfers, global | 8 |
| Concurrent transfers per client address | 4 (stack members fetch in parallel from their own addresses; one address rarely needs more) |
| New requests accepted | 10/s global, 4/s per client; excess is dropped and counted |
| Datagrams processed | 2,000/s on the request socket and on transfer sockets whose peer has not yet ACKed or sent DATA, as a token bucket; excess is dropped before parsing. Transfer sockets with a verified peer are not rate-limited: lock-step ACKs on a LAN or loopback can run well past that rate, and each dropped ACK would cost a full retransmit timeout. |
| Request packet size | ≤ 512 bytes (RFC 2347), else dropped |
| Data packet size | ≤ negotiated `blksize` + 4, else `ERROR 4` and abort |
| `blksize` | Accept 8–1468 (IPv4) or 8–1448 (IPv6). A larger request is answered with our maximum in the OACK, as RFC 2348 allows. These are a 1500-byte MTU minus the IP, UDP and TFTP headers, so no IP fragmentation and bounded per-packet amplification. |
| `timeout` | Accepted only within 1–30 s and echoed. Outside that range the option is omitted from the OACK, as RFC 2349 says, and our default applies. |
| Default retransmit timeout | 2 s, at most 5 retransmits per block, then `ERROR 0` "timed out" and abort |
| `tsize` | On RRQ with `tsize=0`: answered with the file size. On WRQ: checked against the caps. |
| Unknown options | Ignored (RFC 2347). A duplicated option name refuses the request with `ERROR 8`. |
| Transfer modes | `octet` (case-insensitive). `netascii` is refused with `ERROR 0` "only binary (octet) transfers are supported". Network devices use binary for images and configs. If a device needs netascii, add the conversion then. `mail` is refused. |

### 8.2 Amplification

A request is about 20–60 bytes. A reply is up to 1468 bytes. An attacker who forges an allowlisted source can aim our replies at that address. Bounds:

- Replies only ever go to allowlisted addresses, so the victim set is the engineer's own devices.
- **The first packet to a new peer is never retransmitted by the server.** Until the client's first ACK (RRQ) or first DATA (WRQ), we send exactly one packet (OACK, DATA 1, ACK 0 or ERROR) per request received. If it is lost, the client's own retransmitted request gets one more. A duplicate request from the same `address:port` for the same file maps to the pending transfer, not a new one. This keeps the ratio at one packet out per packet in, before the peer has shown it receives our traffic. After the peer's first valid ACK or DATA, normal retransmission applies.
- `blksize` is capped (above), and `windowsize` is not supported (§ 9.4), so one ACK releases one block.
- The request-rate limits in § 8.1 cap the total.

### 8.3 Protocol correctness

- **Sorcerer's Apprentice (RFC 1123 § 4.2.3.1).** When sending, a duplicate ACK for block *n* never triggers a resend of *n+1*. Only the retransmit timer resends. When receiving, a duplicate DATA block is ACKed again, but not written again.
- **Block-number rollover.** After block 65535 the next block is 0. A 1 GB image at 1468 bytes is about 731,000 blocks, so it wraps 11 times; at 512 bytes it wraps 32 times. As receiver we accept rollover to 0, and also to 1 when the client does that. The sender always rolls to 0, which is what tftp-hpa and most device clients expect. A test covers more than 65,536 blocks.
- **TID handling.** Each transfer gets its own socket on an OS-chosen ephemeral port, bound to the chosen address. A packet from the right address but the wrong port gets `ERROR 5` and the transfer continues. On a WRQ, the first DATA must come from the TID that sent the WRQ.
- **Terminating ACK.** As receiver, after the final short block we ACK it and keep the socket open for one timeout to re-ACK a duplicate final DATA (the "dallying" in RFC 1350). As sender, an exact multiple of `blksize` ends with an empty DATA block.
- **Errors.** We never reply to an ERROR packet. An ERROR from the peer aborts the transfer (audited `error` with the peer's message, stripped of control characters and truncated to 120 characters).
- **Malformed packets.** These are answered with `ERROR 4` to an allowlisted source, at most once per source per second, and are otherwise dropped:
  - an unknown opcode;
  - a missing NUL;
  - an empty filename or mode;
  - an odd option count;
  - a non-numeric or out-of-range option value;
  - DATA or ACK on the request socket;
  - an RRQ or WRQ on a transfer socket.

  The parser is a pure function over a `Uint8Array` with explicit bounds checks, and it is fuzzed (§ 10).
- **Disk errors** are mapped to `ERROR 3` or `ERROR 0` with a generic message. Local paths are never sent to the device.

## 9. UI

It is restrained and terminal-first (VISUAL-DIRECTION.md): plain sentence case, one teal accent, no emoji, and existing components (Dialog, settings rows, Menu, Button, Popover).

### 9.1 Where it lives

- **Palette:** **Start TFTP server…**, or **Show TFTP server** while one runs, and **Stop TFTP server**.
- **Files panel:** its `…` (MoreHorizontal) dropdown gets **Serve a folder over TFTP…**, which opens the same dialog. The Files panel is where engineers already think about moving images.
- **File menu:** a **TFTP server…** item.
- No toolbar button and no default shortcut. The action is rebindable in Settings › Keyboard (`tftp.toggle`, unbound).

### 9.2 The dialog (before start)

A single column of settings rows:

1. **Address.** A select grouped by interface (`eth0 · 10.20.0.5`), preselected as in § 4.1. The helper text says "Devices connect to this address". A non-loopback address gets the same `warn` badge (`network`) the port-forwards dialog uses for exposed binds (`ForwardsDialog.tsx`), and the macOS fallback shows `all interfaces`, as forwards do for a wildcard bind.
2. **Port.** `69`, with the helper "Most devices only use 69".
3. **Folder.** The path in monospace, and **Choose…**, which opens main's dialog. Below it, the served-file list (name, size), scrollable, at most 6 rows visible, with "3 files skipped" when relevant.
4. **Allowed devices.** Address chips. The default chip is the active tab's peer, with "from the active tab". An input adds an address and validates its family.
5. **Let devices fetch files** (on) and **Let devices send files to this folder** (off), plus **Largest file** when receiving is on.
6. **Stop after.** 5, 15 or 30 minutes, or 1 hour.
7. A copyable example for the active tab's platform. For example `copy tftp://10.20.0.5/<file> flash:` (IOS), `copy tftp://10.20.0.5/<file> bootflash: vrf management` (NX-OS), `execute restore image tftp <file> 10.20.0.5` (FortiOS), or `copy tftp://10.20.0.5:6969/<file> …` (AOS-CX, when the port is not 69). There is a **Copy** button only, because Hopline cannot type it: `copy` is deny-listed for anything Hopline sends, and insert refuses blocked commands. For Junos, the note says "Junos `file copy` does not support TFTP; use the Files panel (SCP)".

The footer has **Cancel** and **Start** (primary). Port errors (§ 4.4) appear inline above the footer, with their copyable fixes.

### 9.3 Running

- **Status bar.** A quiet text item on the right, in the order of existing items: `TFTP 10.20.0.5:69 · 12:41`. It has a teal dot only while a transfer is active, and shows `· 1 transfer` then. In the last minute the countdown uses the warning token. It shows `· 41 dropped` when anything was dropped. Clicking it opens the dialog in its running view. Its accessible name is "TFTP server running on 10.20.0.5 port 69, 12 minutes left".
- **Running view** (the same dialog):
  - a header line (address, folder, time left);
  - transfers (direction arrow, file, client, a progress bar when the size is known, bytes, state);
  - **Not allowed** (the dropped sources with counts and **Allow**);
  - the footer: **Extend 15 min**, **Stop server** (secondary, destructive style) and **Close** (hides the dialog; the server keeps running).
- **Notifications.** When a transfer completes or fails while the window is unfocused, the existing notifier says "c9300.bin sent to 10.20.0.9 (412 MB)". Nothing is actionable from a notification.
- **On stop,** the status item disappears. A terminal-style toast says "TFTP server stopped (time limit)", or the other reason.

### 9.4 Not now

- `windowsize` (RFC 7440): it would multiply per-ACK amplification by the window. Revisit with a cap of 8 that applies only after the peer is verified.
- Subfolders.
- Netascii.
- More than one server.
- A saved per-session TFTP configuration. That last one is estate-ish and invites always-on use.

## 10. Code layout and tests

**Layout:**

- `packages/transports/src/tftp/packet.ts`: pure encode and decode.
- `tftp/names.ts`: pure name validator.
- `tftp/server.ts`: the protocol engine. It works over an injected `Socket` interface (`send`, `onMessage`, `close`, `address`) plus a socket factory, a clock with timers, and a file-access interface. It is pure state: no `dgram`, no `fs`.
- `apps/desktop/src/tftp-host/`: wires real `dgram` and `fs` to the engine.
- `apps/desktop/src/main/tftp/service.ts`: lifecycle, policy, watchdog, audit, IPC.
- `src/main/ipc/tftp.ts`: zod schemas in the shared schemas file, `.strict()` with length caps.

**Unit (vitest)** use an in-memory socket pair, a fake clock and an in-memory file system:

- The packet codec: round trips; every malformed shape in § 8.3; a fuzz corpus of random bytes (no throw, and only a "drop" or an `ERROR 4` result).
- The name validator: a table of accept and reject cases, covering:
  - `..`, `/x/y`, `\x`;
  - `x:stream`, `C:x`;
  - `CON`, `con.txt`, `LPT1.tar.gz`, `COM¹`, `CON.`;
  - `.hidden`, a trailing space or dot;
  - non-ASCII and bidi characters, 129 bytes, `.hopline-part`.
- RRQ without options; with `blksize`, `tsize` and `timeout`; an oversized `blksize` clamped in the OACK; an out-of-range `timeout` omitted; a duplicate option refused; unknown options ignored.
- Rollover across 65,536 blocks, sending and receiving (rollover to 0 and to 1).
- Sorcerer's Apprentice: a duplicate ACK produces no send. A duplicate DATA is re-ACKed and not written twice.
- Retransmission: at most 5 retransmits, then abort. **No retransmit before the first ACK.** One reply per duplicate request.
- **The gate:** a datagram from a non-allowlisted source causes zero sends and does not reach the parser (spy on the decoder), and the counter increments. The wrong TID from an allowlisted address gets `ERROR 5`; from a non-allowlisted address it gets nothing.
- Rate and concurrency limits. Caps: `tsize` over the cap is refused before ACK 0; crossing the cap mid-transfer aborts and deletes the part file.
- WRQ refused when receiving is off, or when the file exists; the `link()` race (two writers, one wins).
- Deadline: no new requests; in-flight transfers continue until the grace period ends.

**Files (vitest, real temporary directories under `os.tmpdir()`)** cover the symlinked file, the symlinked folder, a hard link (`nlink` > 1), the folder replaced mid-run, part-file cleanup, `0600` mode, and the folder refusals (root, home, `userData`).

**Integration (vitest)**: `tftp-host`'s real `dgram` server on `127.0.0.1` (and `::1`) port 0, against a small test client in the same test. Loopback and ephemeral ports only, never 69 and never a real interface (CONTRIBUTING rule 8).

**Main service (vitest)** with a fake `tftp-host`:

- `disableTftpServer` refuses; `disableTftpReceive` forces receive off;
- invalid policy refuses;
- a wildcard or unknown `{iface, address}` is refused;
- `powerMonitor` `suspend` and `lock-screen`, a vault lock, and quit each stop the server and write an audit row;
- the watchdog kills a host that ignores `stop`;
- dropped and refused rows are capped.

**Simulator.** The simulator's `copy` has no TFTP client today. Phase 2 adds one to `packages/simulator`, shared by the IOS (and NX-OS) vendors:

- `copy tftp://<host>[:<port>]/<file> flash:` and `copy flash:<file> tftp://<host>[:<port>]/<file>`;
- it prints IOS-style progress (`!!!!`) and `[OK - n bytes]`, or `%Error opening tftp://… (Timed out)`;
- the `:port` form is a simulator convenience, because real IOS uses 69 (§ 4.3), and the sim docs say so.

**E2E (Playwright, simulator):**

- open a sim IOS tab, open the dialog via the palette, pick the loopback address with port 0 (test builds only), choose the folder via the test hook, and start;
- type `copy tftp://127.0.0.1:<port>/image.bin flash:` in the terminal; assert `[OK`, the file in the simulator's flash, and a `tftp get image.bin … executed` audit row;
- turn receiving on, then `copy flash:crash.txt tftp://…`; assert the file in the folder with mode 0600, then repeat it and assert "File already exists";
- a request for `../secret` is refused;
- the status-bar countdown and Stop;
- a `suspend` emitted through the test hook stops the server.

Only this spec and the specs touching the Files panel and status bar run, per COMMON.

## 11. Docs to change in phase 2

- A new guide section, "TFTP server", in `docs/guide/connections.md` next to Files and port forwarding. It covers:
  - what it does and the bench workflow;
  - the per-platform device command table from § 4.3;
  - the port-69 fixes per OS;
  - the plain warning in § 5.3.
- `docs/guide/safety-and-audit.md`:
  - source `tftp` in the audit list;
  - a sentence under read-only mode: "It does not affect what you type yourself, port forwards or the TFTP server".
- `docs/POLICY.md` and `docs/guide/team-policy.md`: the two keys, the example and the rollout line (§ 7.1).
- `docs/ARCHITECTURE.md`:
  - a new § 2.5 "TFTP server", with the process, the file-ownership exception and the gate;
  - the `tftp` namespace in § 3;
  - the § 5.1 rows (§ 12);
  - the testing table.
- `SECURITY.md`: § 12. The settings reference, if `tftp.folder` is user-visible (it is internal; probably not).

## 12. Threat-model additions

**ARCHITECTURE § 5.1, new rows:**

| Asset | Threats | Controls |
| --- | --- | --- |
| Local files | A remote name escaping the served folder (`..`, absolute paths, `\`, ADS `:`, reserved names, Unicode tricks); a symlink or hard link in the folder pointing elsewhere; overwriting the user's files; disk exhaustion | One flat folder chosen in main's OS dialog (root, home and app data refused). Names are validated and rejected, never rewritten. `O_NOFOLLOW` plus `fstat` (regular, `nlink` 1, same device). The folder's identity is pinned at start. Receiving is opt-in per run: `O_EXCL` part files committed with `link()`, mode 0600, per-file and per-run caps, free-space floor. |
| This machine on the network | An unauthenticated UDP listener: scanning, parser bugs reachable from the LAN, floods, a listener left running | Off unless started. Explicit bind to one listed address (no wildcard except the warned macOS port-69 fallback). A source allowlist checked before parsing. A memory-safe, fuzzed parser in a separate process with no secrets. Rate and concurrency limits. A time box enforced in two processes. Stop on sleep, lock, vault lock and quit. Never restored. |
| Other hosts (reflection) | Forged requests making Hopline send data to a victim | Replies only to allowlisted addresses. At most one packet per request before the peer is verified. `blksize` ≤ 1468/1448, no `windowsize`. Request-rate limits. |
| Served file contents | Disclosure to anyone who can forge an allowlisted source and see the replies | Documented as inherent to TFTP (§ 5.3). Served files are listed before start. Time box. The guide's warning. |
| Audit integrity | A flood filling the append-only log | Drops are aggregated into the stop row. Refused requests are capped at 50 rows per run. |

**SECURITY.md:**

- Promise 6, "Nothing leaves the machine unasked", gains: "…and files you serve with the TFTP server, only while it runs and only to the addresses you allowed."
- A new promise 7, "**The TFTP server is off unless you start it.**" It listens only on the address you choose, answers only the addresses you allow, reads and writes only the folder you chose, never overwrites a file, and stops by itself.
- Examples of in-scope reports:
  - reading or writing outside the served folder;
  - overwriting an existing file;
  - any reply to an address not on the allowlist;
  - a server still answering after Stop, its deadline (plus the in-flight grace), sleep, screen lock, vault lock or quit;
  - a TFTP server started without the user's action or restored after a restart;
  - a policy with `disableTftpServer` (or an invalid policy) that still lets one start.
- Out of scope, stated: someone who can forge an allowlisted address on your network segment, within what § 5.3 describes. Also a local user who can write to the served folder.

## 13. Open points for the security review

1. Is "read-only mode does not gate TFTP" (§ 7.2) acceptable? Or should a `readOnly: true` policy imply `disableTftpReceive` (or `disableTftpServer`) unless the policy says otherwise?
2. The macOS wildcard fallback (§ 4.4): keep it as an explicit opt-in, or refuse port 69 on macOS and require a redirect (`pfctl`) the way Linux does?
3. Is 30 minutes of in-flight grace past the deadline too generous?
4. Should receive mode also require that the active tab's device be on the allowlist? That would tie it to a device the engineer is actually connected to.
