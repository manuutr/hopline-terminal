# Changelog

## 1.4.1 · 2026-12-01

### Fixed
- **Blurred terminal after long log output.** A long line with double spaces in it, such as FortiOS `execute log display`, was taken for a wide table, so Hopline kept thousands of columns (the "5673 columns · Wrap" chip). The terminal canvas then grew past Chromium's limit and was drawn downscaled, which blurred the text, most visibly after minimizing and restoring the window. Preserved table widths are now capped at 512 columns and at what the canvas can draw at the display scale; anything wider wraps.

### Security
- Build tooling: cross-spawn 7.1.2 (GHSA-ghv9-86vm-4v8m, command injection on Windows). It is used only by electron-builder at build time and does not ship in the app.

## 1.4.0 · 2026-11-30

- **Ask Hopline.** Press Ctrl+Shift+L (⌘L on macOS) and a bar opens over the terminal. It already knows the device, its CLI mode, your selection and the last command ("Last: show ip bgp sumary (error)"). The answer streams in a card under the bar. Commands come back as rows: **Insert** types one at the prompt without pressing Enter, and **Run** is offered only for reads the guard allows. A proposed change opens in the assistant panel for approval; the bar never approves. **Continue in panel** shows the same conversation. While it works, the AI colours flow around the pane's edge. Without a tab, it answers general questions. To open it with a double tap of Ctrl (⌘ on macOS), turn on Settings › Assistant › **Double-tap Ctrl to ask**. [Design notes](docs/design/SUMMON.md)
- **Explain · Fix on errors.** When a device rejects a command (`% Invalid input`, `Unknown command`), a small chip appears next to the error. **Explain** asks the assistant why. **Fix** asks for the corrected command, which arrives as a normal proposal for you to approve. Select a few lines of output and an **Ask · Explain** chip appears at the end of the selection. Nothing is sent until you click. Esc hides a chip; dismiss one kind three times and it stops offering itself. Turn them all off in Settings › Assistant › **Inline hints**. [Design notes](docs/design/LIVENESS-AI.md)
- **A live status line for the assistant.** The thinking dots become one line that says what is happening and for how long, for example `Reading show ip interface brief on core-sw1 · 1.2s`, followed by `Esc to stop`. Each tool step is a row with its command, device, time and size. Read-only steps start folded; blocked steps start open with the reason. Answers end with `Answered in 6.2s · 3 steps`. The reply no longer pulls you to the bottom while you are reading further up. Fleet, workspace chat and packet chat use the same status line and rows.
- **Running commands show a timer.** A command that has not returned its prompt after 2 seconds shows `show tech · 0:07` in the connection strip, then `done 0:41`. A command of 10 seconds or more that finishes in a background tab marks that tab with a dot, and the tooltip says how long it took.
- **The focused tab's vitals are in the status bar.** The CLI mode (`exec`, `priv`, `config`), uptime, an activity mark, syslog alerts with a jump to the latest, and an echo RTT sparkline of the last 60 samples. Before, these lived only in the sidebar, which hides while a tab is open.
- **Catch-up when you come back.** Return to a tab after 2 minutes or more away and a row reads `Since 14:02 · 412 lines · 3 syslog (1 sev-3)`, with **Summarize**.
- **You can see when the assistant is typing.** While it drives a tab, the pane has an edge in the AI colours and the strip names the command it is running.
- **Watch counts down and shows trends.** It shows the time to the next read and marks each read as it lands. Counters that move between reads get a delta and a small trend line, and rising error or drop counters are flagged. **Explain changes** on Watch and **Explain report** on the change check ask the assistant. The Neighbors view says when it was last read.
- **A calmer, crisper window.** Dark surfaces are neutral greys instead of blue-tinted ones, and edges are single hairlines. Menus, popovers, toasts and dialogs each get their own soft shadow instead of a doubled border. [Design notes](docs/design/PREMIUM-POLISH.md)
- **One menu everywhere.** Every menu now looks and moves the same way: the menu bar, every right-click menu, the Files, Backups and table menus, and the snippet bar. Menus grow from where they were opened and fade out when they close, and the highlight slides between rows. Rows are 28 px, shortcuts are right-aligned and submenus have a chevron. On/off entries are check items with one stable label: **Command block tools**, **Semantic colors**, **Wrap long lines** and **Favorite**.
- **Sidebar.** Hovering a saved session shows **Connect in split** and **More**. Selected rows use a quiet pill, folder chevrons turn, and the tab close button fades in. Hints on sessions, tabs and the status bar are themed tooltips instead of system ones.
- **Dialogs and panels.** Dialogs scale in from the centre. Settings pages rise into place, and the Settings footer no longer shifts. The workspace tour glides between steps, the connection details open as a popover, and the assistant's suggestions are quiet buttons. The command palette opens fast with no blur behind it.
- **The AI has a colour of its own.** Ask Hopline, its answer card and the inline chips are liquid glass with a thin Siri-like rim of blue, violet, pink and amber. While Hopline thinks, the colours flow around the pane's edge with a soft glow, and the live dot is a small turning orb. The assistant composer gets a gradient focus ring, and the "assistant at the wheel" rail uses the same hues. Everything else keeps the one teal accent, and approvals and risk labels stay the loudest thing on screen. High contrast and reduced transparency use solid surfaces with one accent, and reduced motion stops the flow. [Design notes](docs/design/VISUAL-DIRECTION.md#ai-colour-and-glass-14)
- **More motion, never on the terminal text.** Opening the assistant or the sidebar is one smooth move, and **Continue in panel** carries the Ask Hopline card into the assistant. Picking a theme in Settings previews it live, revealed in a circle from the option you clicked. A new split pane wipes in from its divider, zoom grows the pane in place, and a closed pane fades out. Tab rows slide in and fold away. The status dot rings once when a session connects or reconnects, and the connect bar fills before it fades. RTT, alerts, uptime minutes, Watch deltas and Fleet counts roll when they change. The window settles in once at launch. Reduced motion turns all of this into instant changes. [Design notes](docs/design/PREMIUM-POLISH.md#motion-14)
- Buttons press in slightly when clicked. Scrollbars are thin and quiet, and switching theme no longer fades colours one by one. Reduced motion, from the system or Settings, turns all of this into instant or opacity-only changes.

- **FortiOS change checks compare by row on current firmware.** On 7.x the routing table, HA status and BGP summary did not parse (the legend line `V - BGP VPNv4`, `Group Name`/`Group ID`, `VRF 0 BGP router identifier`) and OSPF neighbors had no parser, so all four fell back to a text comparison. Hopline Terminal now reads them itself, including OSPF codes such as `O E2` and equal-cost next hops: a route losing a path, a BGP peer dropping to Active, an OSPF neighbor going away, or a primary and secondary swapping is reported by name.
- **SD-WAN health check (FortiOS).** **Check** adds `diagnose sys sdwan health-check`: a member going dead or its SLA map changing is a finding; latency, jitter and loss are ignored.
- **FortiOS autocomplete.** `config`, `show`, `show full-configuration` and `get` now complete about 120 common tables (system, firewall, router, VPN, user, log, security profiles, switch and wireless controllers) instead of stopping after the second word.
- **FortiOS reads without approval.** The session filter (`diagnose sys session filter …`, then `list`), the ping and traceroute source (`execute ping-options source …`), policy lookup (`diagnose firewall iprope lookup …`), `diagnose sys top <delay> <lines> <iterations>` with up to 10 refreshes, `diagnose hardware sysinfo memory|conserve|shm`, SSL VPN, firewall auth, FQDN, IP pool and VIP real-server lists, IPv6 route/address/neighbor lists, `diagnose sys session6`, `diagnose sys ha dump-by`, `diagnose debug config-error-log read`, `diagnose autoupdate versions` and `execute sensor list` are now reads. `diagnose debug flow` and `diagnose debug enable` still need approval.
- **FortiOS in the device panel.** **Neighbors** lists LLDP links from `diagnose lldprx neighbor summary` (or `diagnose lldp rx neighbor summary` on 7.6.3 and later). **Check** adds high availability and IPsec tunnels: a failover or a tunnel losing its selectors is a finding, packet counters are not. The equivalents table gains FortiOS interface status and LLDP, and new rows for HA, ARP, CPU and memory, sessions, security policy, DHCP leases and the log. Seven more FortiOS output templates are bundled (LLDP port details, log display, ping, traceroute, date, time, NIC details). The assistant gets FortiOS hints: no commit, VDOM wrapping, `edit` creating entries, `append` for list fields, and the reads worth knowing.
- **FortiOS: safer by default.** The SNMP community (`config system snmp community` › `set name`) is masked before anything reaches a model. Bringing an IPsec tunnel up or down, renewing a DHCP lease, clearing the ARP table or DHCP leases, and config lines that can lock you out (`set allowaccess`, `unset allowaccess`, `set trusthost…`, management ports, `set vdom-mode`, `set status disable`) now ask for the typed hostname like other disruptive changes. `get system performance top`, which never returns, is refused like `diagnose sys top`.
- **GitHub Copilot runs commands.** With a Copilot subscription the assistant now investigates on its own instead of listing commands for you to run: it calls Hopline Terminal's device tools through the Copilot client, and every call goes through the same guard, audit log and approval cards as an API model. Each step is one Copilot request. ChatGPT stays in suggest mode for now; fleet runs still need an API key or Ollama.
- GitHub Copilot: Hopline Terminal now finds the Copilot CLI that `gh copilot` downloads (`~/.local/share/gh/copilot`), so `gh copilot` users no longer see "Install Copilot CLI".
- ChatGPT and Copilot clients receive the proxy and CA settings (`HTTPS_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`) Hopline Terminal was started with, for networks with a TLS-inspecting proxy.

## 1.3.1 · 2026-11-29

- **Update** in Settings › Updates & privacy downloads the new version's installer for your system and checks it against the release checksums. On Windows and macOS, **Install now** opens it and closes Hopline Terminal, and it waits until no session is open. On Linux the AppImage, deb or rpm goes to your Downloads folder with the command that installs it. Nothing downloads until you press Update. Signed builds still install updates by themselves when you quit.
- Releases list ten files instead of 32: the six installers, the three update feeds and `SHA256SUMS.txt`. The per-file `.sha256` files and the block maps are gone, and the macOS zips are published only for a Developer ID build.

## 1.3.0 · 2026-11-29

- The device panel, beside the terminal, lists the CDP and LLDP links of the device in the focused tab, as a patch-panel diagram (this device, a line per cable with both ports, each neighbor with its platform and address) or as a list. A neighbor that matches a saved session has **Connect**. Open it from **Device** in the status bar or the Session menu. [Guide](docs/guide/device-panel.md)
- **Change check** snapshots interfaces, BGP peers, OSPF neighbors and the routing table before you change a device by hand. **Compare now** reads them again and lists what is gone, changed or new. It ignores uptimes and counters, and says **could not compare** when a reading is missing instead of reporting no change. The snapshot stays in memory until Hopline Terminal quits.
- **Watch** runs a show command again every 5 seconds to 5 minutes on a second connection and highlights what changed between reads. **Notes** keeps per-session notes beside the terminal. Each view has **Copy** for a ticket.
- Pasting several lines shows what each line is (configuration, disruptive, deny-listed), following the CLI modes the lines enter. With a disruptive or deny-listed line, Cancel has focus.
- Assistant requests now mask IKEv2 and AAA pre-shared keys, `show snmp community`, `show crypto isakmp key` and `show key chain` secrets, passwords that contain spaces, `;` or `{`, MACsec keys and PAN-OS API keys. BGP peer descriptions, SNMP locations and static host names now get aliases.
- Junos `top` and `up` prefixes no longer hide the command they carry, and Junos event policies and scripts are refused at any level, including configuration groups. A relative `disable` asks for the typed confirmation. FortiOS auto-scripts are refused under `config global` and `config vdom`. On Junos, a single quote no longer hides a pipe. PAN-OS URL and DNS-proxy lookups need approval.
- Gemini and OpenAI tool calls that arrive with `finish_reason: "stop"` now run, and the connection check accepts those models.
- Packet frame details name the DNS response code, for example `3 (NXDOMAIN)`.
- The session host applies backspaces when it reads the prompt, so a `--More--` pager erased over its full width no longer hides it. ssh_config imports ignore trailing comments and use whichever of ProxyJump or ProxyCommand comes first. CSV imports replace port 0 with the protocol default.
- Saved session rows announce their visible details, and split connection tabs announce the pane count.

## 1.2.1 · 2026-11-27

- Added macOS downloads for Apple Silicon and Intel. Each architecture has a DMG installer and a ZIP archive.

- Renamed the desktop app to Hopline Terminal. Existing sessions, credentials, log directories and administrative policy paths carry forward.

## 1.2.0 · 2026-11-27

- Use OpenAI or Gemini API keys, or sign in with ChatGPT or GitHub Copilot, in addition to Ollama and Anthropic.
- Try packet filtering offline using the [two-frame DNS example](docs/examples/dns-failure/README.md). The bundled decoder includes the Wireshark 4.6.10 security fixes. The installer toolchain uses a patched version of minimatch.

- Settings now groups workspace, assistant, connection and terminal preferences on dedicated pages. Choose **Show tips** for field explanations. **Help → Workspace tour** introduces saved sessions, the terminal, chat and packet attachments.

- Ask the workspace assistant for help before connecting. It suggests saved devices, carries a diagnostic question into the session you select, and can bring device or packet findings back into a follow-up. Open connections now stay in the left sidebar.

- Exclude the simulator from production packages and hide legacy simulator bookmarks and their unused login in upgraded profiles, including session pickers and fleet lookups.

- Drop a PCAP or PCAPNG into the Assistant to discuss it without a live session. Hopline includes the offline decoder and can also collect and transfer captures from devices. The packet view includes Wireshark display filters, protocol counts, frame details and optional AI-assisted troubleshooting. [Packet capture guide](docs/guide/packet-capture.md)

## 1.1.0 · 2026-11-26

- AI requests replace recognized device names, management hosts, session tags and interface descriptions with temporary aliases. This includes chat, fleet investigations and replayed tool results. See the [privacy guide](docs/guide/privacy.md#assistant-requests) for examples and coverage.
- Update checks keep the rollout identifier on the device. Notifications open the GitHub release repository configured when the app was built.
- Quick Connect keeps keyboard focus when opened immediately after closing connection details. A dialog opened from the command palette responds to the first Escape. Screen readers announce the returning prompt when successive commands end at the same device.
- [Troubleshooting examples](docs/examples/) document routing evidence, change review and rollback in the desktop app.

## 1.0.1 · 2026-11-26

- Fresh installations open with an empty device inventory. The simulator runs in development and tests.
- Resize a terminal table from its top edge or a multi-device results window from its lower-right corner. Both remember their size and support keyboard resizing.
- Windows x64 installer, Linux x86-64 AppImage and Debian package.

## 1.0.0 · 2026-11-26

Hopline’s first stable release brought SSH, Telnet and serial sessions into a split-pane workspace. Engineers can parse command output, compare devices and investigate with an optional guarded assistant. Configuration proposals include the commands, rollback and verification.
