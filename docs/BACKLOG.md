# Technical follow-ups

- **SecureCRT keyword highlighting import.** Highlight rule sets import Hopline JSON only. Reading SecureCRT keyword `.ini` files would convert their keywords (and regex keywords, through the same safe-subset validator) into a rule set; a sanitized sample file with its colours is needed.
- **Session imports.** SecureCRT session imports read connection settings. A sanitized button-bar export and its expected snippet mapping would help extend the importer to saved buttons.
- **On-device verification.** Real Junos commit-history samples can help validate how Hopline identifies pending and confirmed commits across releases. Include both the command and a sanitized result.
- **Privacy fixtures.** A partial terminal selection can omit the header identifying a description column. Include the complete command output and the partial selection when reporting an example. Review exported session logs locally before sharing them.
- **Electron tests.** The session-host timing checks are sensitive to CPU starvation. Run with an isolated profile and a quiet machine. Record the affected OS, test and trace when a retry changes the result.
- **Template backtracking.** `cisco_ios_show_platform.textfsm` uses `^(-+\s*)+$$`, which backtracks exponentially on a long run of dashes followed by other text. The main-process vm timeout bounds it at about 200 ms. Upstream `^-[-\s]*$$` would match the same lines; patching locally would be lost on the next template refresh.
- **Shell prompts.** An NX-OS `bash-4.4#` prompt is detected as an exec prompt named `bash-4.4`, and an IOS `R1(tcl)#` prompt falls back to config mode. Both need the user to have entered the shell already.
- **Pager erase on real IOS.** Prompt detection is verified against the simulator, which erases the whole ` --More-- `. If a device erases only nine columns, the prompt keeps a leading space and stays unrecognized until the next prompt (it fails closed). A sanitized raw capture of quitting the pager would settle it.
- **Account sign-in on Windows.** During each ChatGPT or Copilot turn, a plaintext `auth.json` exists under the profile's `run-*` folder. File modes protect it on Linux and macOS, but not on Windows.
- **Change check commands scroll.** The change check's commands (and the route summary it reads when the routing table is larger than 64 KB) scroll through the terminal. A quiet mode would need the session host to read without echoing. A routing table that grows past 64 KB only after the change shows "could not compare" until a new before snapshot is taken.
- **Neighbor view.** It shows one hop, as a diagram or a list. LLDP on IOS XR, AOS-CX and VRP (`TOPOLOGY_COMMANDS`) is not done. FortiOS uses the LLDP summary, which has no management address. The comparison has been run against the simulated IOS XE, EOS, NX-OS, Junos, IOS XR and PAN-OS devices only.
- **Watch.** It runs only on a background connection with a stored credential, or in the tab (whose terminal then scrolls with every read). Ideas, not done: a watch that survives a window reload is listed again but its earlier reads are lost; per-column highlighting for tabular output; an optional "stop when this line changes" condition.
- **Session notes.** Notes never reach the assistant. An explicit, per-session "share notes with the assistant" switch could help (circuit IDs, known quirks), but it would need its own redaction and an entry in the privacy page first.
- **Code signing.** Updates install themselves only on signed builds (docs/SIGNING.md). macOS is signed and notarized since 1.4.0. Until a SignPath Foundation project or Azure Artifact Signing exists for Windows, Windows and Linux users update with the Update button, one click and their own run of the installer.
- **Held dependencies.** Vite 8.4 with electron-vite fails the typecheck of `apps/desktop/electron.vite.config.ts` (TS2321, excessive stack depth), and react-resizable-panels 4.26 breaks divider resizing (e2e `splits.spec.ts:163`). Dependabot ignores both (`.github/dependabot.yml`); typing the config function explicitly and checking the panels changelog would lift the holds. The other six updates from PR #15 were taken.
- **More aliasing.** VLAN names, the Junos `show lldp neighbors` system-name column and `<hostname> uptime is` lines can still reach a model verbatim.
- **FortiOS.** The plan and status of the FortiOS work are in [research/fortios-gaps.md](research/fortios-gaps.md); items marked 🔬 need output from a real FortiGate.

[Project direction](ROADMAP.md)
- **Premium polish follow-ups (1.4).** These were deferred from [PREMIUM-POLISH.md](design/PREMIUM-POLISH.md):
  - **Palette exit.** The command palette unmounts at once when a command runs, so a dialog the command opens keeps Escape. Fading it out needs a CommandSurface close that drops its focus trap and Escape layer during the exit.
  - **Deferred spinner.** LoadState needs a deferred-spinner helper at 200 ms; callers use `.delayed-skeleton` for now.
  - **Composer chip.** `.question-chip` survives only on the composer mention pill and could become a ghost style.
  - **Close button colour.** There is no on-danger foreground token; the window Close button uses `text-canvas`.
  - **Double hint.** `SessionSignal` in `ConnectionStrip.tsx` keeps a native `title` inside tab rows that now show a themed tooltip, so both can appear on hover.
  - **Motion capture.** Record overlay motion (flipped dropdown, submenu, menu-bar scrub, highlight jumps, dialog, palette, toast, tooltip skip) in both motion settings. Only the tab indicator has frame evidence today.
  - **Guide images and benchmark.** Regenerate the `docs/guide/img` screenshots and run `npm run bench` against the new palette timing.
- **Liveness and inline AI follow-ups (1.4).** These were deferred from [LIVENESS-AI.md](design/LIVENESS-AI.md):
  - Citations from answers back to terminal lines.
  - The inline `@ai` command card, next-check ghost text, a countdown to verify after a change, and proposals that stream in.
  - Esc in the terminal should stop an assistant run. It only cancels an `@ai` capture today, so the pane says "Assistant running …" without "Esc to take over".
  - The step timeline has icons for pending and waiting-for-approval steps, but no step is ever in either state; proposals stay cards.
  - Commands sent by the assistant or by **Run on…** are not timed, and on a session whose platform is still being detected, typed commands are not timed either.
  - `.thinking-dots` in `styles.css` is unused and can go.
- **External secret stores (1.5).** 1Password (`op read`) is done for a password profile's password ([sessions guide](guide/sessions.md#password-from-1password)). Not done: a key passphrase from 1Password (no column marks it without a schema change), HashiCorp Vault, Delinea Secret Server, and OpenSSH certificates or FIDO (`sk-`) keys, which ssh2 1.17 cannot parse even through an agent.
- **Ask Hopline voice input (1.4).** Deferred from [SUMMON.md](design/SUMMON.md): opt-in push-to-talk in the summon bar (hold a key, speak, release), transcribed on this machine with whisper.cpp. It stays local because the microphone hears more than the question: hostnames, customer names and people nearby, before any masking can apply, and a cloud speech service would be a new egress path outside the egress log. The model download (about 150 MB for `base.en`) should be opt-in too.
