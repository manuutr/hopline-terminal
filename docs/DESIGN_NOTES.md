# Design notes: ui-polish

> Work log for the overnight `ui-polish` pass. The sections below the summary are written as the work progresses; the summary is filled in last.

## Summary

_In progress._

## Screenshots

Before/after captures live in [`docs/ui-polish/`](ui-polish/).

## Behaviour changes

_In progress._

## Open questions

- **Brand casing: "NetAira" or "Netaira".** The goal brief writes "NetAira". The shipped product, the 1.7.0 release, the icon, the wordmark and the repo all use "Netaira".
  - Changing the casing is a brand decision, so I kept "Netaira" and did not mass-rename.
  - Any leftover user-visible "Hopline" text becomes "Netaira".

## Next steps

_In progress._

---

## Ground rules for this pass

- **Branch.** Everything is on the local `ui-polish` branch, cut from `main` at `f23c3fdc` (PRs #64–#77 merged). It is never pushed or merged.
- **Check gate.** There is no lint script in the repo (checked `package.json` and `apps/desktop/package.json`). The gate after each step is:
  - `npm run typecheck`
  - `npm test`
  - `npm run build`
  - the e2e specs the step touches
  - **Never run:** `p8-security` and the full e2e suite. `p8-security` still opens a real browser on WSL.
- **Terminal latency.** "Nothing delays terminal I/O" is checked with `node bench/run.mjs --grep latency` before and after the motion work.
- **Remaining "Hopline" strings stay.** They are legacy storage, policy and log paths: `main/legacy-identity.ts`, `main/settings.ts` and `main/policy/policy.ts`. They keep pre-1.7 installs working. They are not user-visible text and renaming them would break existing data (hard rule).
- **Profiles.** Manual app runs for screenshots use a throwaway `NETAIRA_USER_DATA` profile. The owner's dev app uses the Development profile and must not be migrated by an experiment.

## Starting state

PRs #74–#77 already covered a large audit (`scratchpad/ux-audit/REPORT.md`, 32 findings):
- design tokens, a spring motion vocabulary and primitives
- the read-only switch with a confirm on loosening
- the folded backup capture
- one reconnect countdown
- undo for a new conversation

Still open from that round:
- **Dialogs batch (F11–F15, F23, F26, F30, F31).** It is still running on its own branch and will be brought into `ui-polish` locally. Settings, onboarding, palette and the session dialog wait for it.
- **Capture chat.** It has no model picker since the header model chip was removed.
- **Workspace chat.** "New conversation" there has no undo; it needs a main-process change.
- **Terminal caret.** It never stops blinking when idle. The `.terminal-caret[data-idle]` style exists, but `features/terminal/caret.ts` doesn't set it.
- **14 `TODO(batch1)` / `TODO(batch3)` markers.** The tokens and props they wait for now exist (`text-title`, `disabledReason`, spring tokens and others).
- **Stale docs.** `docs/design/PREMIUM-POLISH.md` (old reduced-motion rule) and `VISUAL-DIRECTION.md` (says the header shows the model).

## Audit: ranked gaps

I used the app the way a network engineer would: quick connects, saved sessions on IOS-XE, EOS, Junos and NX-OS, splits, a link drop, a wrong password, troubleshooting with Aira (ask, stream, propose, approve, reject, read-only), the device panel, the palette, Settings, the status bar at narrow and wide widths, and light theme. The screenshots are in [`docs/ui-polish/before/`](ui-polish/before/), and "shot NN" refers to them.

The list is ranked by how much each gap hurts trust or the daily flow. Status is updated as the work lands.

| # | Sev | Gap | Evidence | Status |
|---|---|---|---|---|
| G1 | P1 | Opening a session never reuses its tab: tree double-click, tree Enter, palette Connect, menus and first run all call `openSession`. A split row takes the name of its focused pane, so the same host appears two or three times in Open connections and Mod+P. | shots 07, 09–11, 37; `lib/connect.ts:9`, `StatusGlyph.tsx:103` | open |
| G2 | P1 | Aira is a static 28 px image. The empty state uses a generic icon. She has no visible states: offline is a bare red dot, and "waiting for you" and "done" don't show. First run never introduces her. | 17, 18, 20, 21 | open |
| G3 | P1 | A proposal shows only the added lines, with no before/after against the running config. | 22, 40 | open |
| G4 | P1 | Turning read-only on leaves a pending card armed. Main does refuse at run time, but the card still offers Approve or Run disruptive. | 25, 26; `ProposalCard.tsx` | open |
| G5 | P2 | The provider health dot is the same red as "session lost", has no words, and the provider name is cut to "cloud". | 27, 38; `TrustBar.tsx:79` | open |
| G6 | P2 | A quick connect stays named `admin@127.0.0.1:42173` after the device announces its hostname, and is cut at 900 px. | 06, 36 | open |
| G7 | P2 | Reconnect and auth failure are noisy. The strip shows a spinner and a ring. The terminal prints "Connection lost: connection lost." and one failure line per retry, never "Reconnected". The password dialog stacks over the quick-connect panel. | 13–16 | open |
| G8 | P2 | Onboarding has three systems, and its progress ring looks like a spinner. | 01–04 | partly fixed by the dialogs batch (one flow, pips). Aira's introduction is still missing. |
| G9 | P2 | The status bar has up to 13 items, 9 of them unlabeled abbreviations. It leads with `admin@127.0.0.1:44279`, not the device. | 35, 36 | open |
| G10 | P2 | Read-only shows twice permanently (header and status bar), and the toast lands on its own confirm popover. | 25–27, 37 | open |
| G11 | P2 | Settings mix Cancel/Save with "saved at once". | 33, 34 | fixed by the dialogs batch |
| G12 | P2 | Device-panel reads (CDP/LLDP and snapshots) scroll the user's live terminal away. | 28, 29 | open |
| G13 | P2 | Four names for the assistant (AI panel, Ask Netaira, Assistant, Ask AI), inconsistent chord shapes, and no `?` to open the shortcut sheet. | 32, 36 | open |
| G14 | P3 | One session can show three times in the tree: Favorites, Recent and its folder. | 07 | open |
| G15 | P3 | Platform chips borrow the accent (EOS) and warning (FortiOS) colours. | `styles.css:783` | fixed (foundation): one neutral `PlatformChip` |
| G16 | P3 | Monospace is used for labels (chips, "cloud", "priv", RTT, pills): 204 uses in 70 files. Times mix 12 h and 24 h. | — | fixed (foundation): labels in the UI face (207 → 186 `font-mono`), one time formatter |
| G17 | P3 | The Open connections count counts rows, not sessions. | 09 | open |
| G18 | P3 | Rejected proposal cards stay fully expanded. | 24 | open |

The goal's own list maps onto these:
- duplicate Open connections → G1
- rainbow badges → G15 (three borrowed tones, not a rainbow)
- truncated labels → G6 and the Neighbors diagram (`NeighborDiagram.tsx` `fit()` measures mono widths for sans text)
- the red "Anthropic cloud" dot → G5
- Read-only twice → G10
- the status bar → G9
- inconsistent controls → the foundation step (icon sizes 10/12/14/16 at strokes 2/2.5/3, and Reject drawn three ways)

**Hopline check.** There is no visible "Hopline" UI text. The edge cases are:
- the import picker's `*.hopline` filter label
- the sync file name `hopline-sync.hopline`
- a legacy policy path shown only when a pre-1.7 policy is active
- the Windows toast AppUserModelID `dev.hopline.app`

The file names and IDs are storage contracts, so they stay. The picker label and the policy path display get Netaira wording where that is display-only.

## Plan

1. **Foundation (serial, one branch).**
   - One token file.
   - The system UI font policy, with mono only for terminal, code, commands and hosts.
   - Neutral platform chips (G15).
   - One time formatter (G16).
   - Icon size and stroke scale.
   - One button treatment per role.
2. **Then three non-overlapping tracks in parallel:**
   - **A, sessions and connections:** G1, G6, G7, G12, G14, G17, and the diagram labels.
   - **B, Aira and the assistant:** G2, G3, G4, G5, G10, G18, and the live step timeline.
   - **C, status bar, shortcuts and palette:** G9, G13, the palette Connect list from G1, and Aira's introduction in onboarding once Track B's component exists.
3. **Second pass** from fresh after-screenshots.

## Decisions log

Format: **what** · why · what I wasn't sure about.

### Aira's state art

**What:** nine matched poses, one 3×3 sheet made with Nano Banana 2 from the shipped Aira tile as reference. They are cut into 256 px WebP tiles in `renderer/src/assets/aira/`, about 12 KB each, and previewed in `docs/ui-polish/aira-states.png`:

- idle
- blink
- listening
- thinking
- working
- success
- warning
- error
- read-only

**Why:**
- Aira becomes the protagonist, so she needs real expressions, not one static tile with a coloured ring.
- Every tile shares the same framing, so states can cross-fade without the character jumping.
- One sheet keeps the style identical across states; separate generations drift.

**What I fixed by hand:** the "working" laptop had a third-party logo, which I painted out with the lid's gradient. Nothing else was retouched.

**Not sure about:**
- The poses are raster, so "animation" means cross-fades plus small transforms (a breath on state change, a blink, a tilt), not skeletal motion. That fits "calm, not loud" and the credit budget (2 credits).
- A future pass could commission a Rive or Lottie rig if the owner wants more character motion.

### Bringing in the dialogs batch (cherry-pick, not merge)

**What:** the seven commits of the dialogs, settings, onboarding and palette batch were cherry-picked onto `ui-polish`. They cover these findings from the previous audit:
- Settings apply instantly.
- An idle tab closes with **Reopen**.
- The first-run flow and Getting started are one flow.
- The palette suggests commands.
- The new session form puts Host first.
- Disruptive actions use one colour.
- The fleet copy was simplified.
- The changelog conflicts were resolved by hand, keeping the newer wording.

**Why:** that batch was briefed before this goal and had already pushed PR #78. The goal says never push or merge, so the commits come in locally, #78 is left untouched, and `main` does not move.

**Verified after the pick:**
- typecheck clean
- 5,631 unit tests
- `npm run build`
- 42 e2e tests: settings-ux, onboarding, splits, safety, motion, trust-policy, backups, a11y-axe

**Not sure about:** the stale PR #78 can be closed once `ui-polish` is reviewed, because its content is a subset of this branch.

### Foundation step (branch `foundation`, from `ui-polish`)

**One token file.** Every token (colour, spacing, type, radius, elevation, icons, motion, focus) and the Tailwind `@theme` wiring moved from `styles.css` into `styles/tokens.css`, with a header that explains the scale. `styles.css` imports it first. · One place to read and change the system; the parallel tracks can't drift by adding tokens in feature files. · It is a pure move: the built CSS has the same lines, only the token blocks sit earlier in the file. Two component-local custom properties (`--dur-step-open` in `assistant.css`, `--glass-*` in `ai-glass.css`) stay with their rule because they are not shared.

**UI face per OS; Inter stays on Linux.** macOS uses SF (`-apple-system`), Windows Segoe UI Variable, Linux the bundled Inter. · Linux has no one system UI face (Cantarell on GNOME, Ubuntu, Noto Sans on KDE, DejaVu elsewhere), and their metrics differ enough to break dense rows; Inter keeps every distribution the same. · A user on a well-configured KDE desktop might prefer their own face. A later setting could offer "system font" on Linux.

**Mono only for data.** `design/typography.tsx` holds the rule and two helpers: `dataText` (mono: commands, config, hostnames, IPs, ports, interface names, paths, keys) and `uiNum` (UI face with tabular figures: RTT, uptime, durations, counts). Labels are plain UI text. Converted: the status bar's CLI mode, DTR/RTS and BREAK; the strip's RTT, protocol pill and wrap toggle; the trust bar's local/cloud; platform codes in send-to-many and fleet; durations and the token total; workspace protocol pills; egress timestamps; the modem name; packet protocol counts. Mixed lines (TFTP status, workspace chat, scope match, device check rows) keep only the data mono. · Mono on labels made the chrome read like a log file and fought the "terminal is the hero" rule: mono now means "this is device data". · Kept mono on purpose: version strings in About (they include build hashes), counter values and deltas in the device trends (device data), the neighbor diagram (Track A owns its text measurement), the palette's prefix glyphs (`>`, `@`: you type them). `test/typography.test.ts` ratchets the count (186) so it only goes down.

**Neutral platform chips (G15).** One `PlatformChip` (`.platform-chip`): UI face, 11 px medium, `fg-muted` on the `active` fill, a fixed 3.5 em width so the tree's chip column stays aligned. Used in the tree, the composer's mentions, send-to-many and fleet. · A platform is not a state, so it gets no colour; colour on a chip now always means state. · The snippet editor's platform toggles keep the accent when selected, because there it is the selected state.

**One time format, 24-hour everywhere.** `fmtTime` and `fmtWhen` moved into `shared/time.ts`; `lib/time` re-exports them with `ago`, `elapsed` and `clock`, and `lib/when.ts` is gone. Every shown time uses them: the device panel (was 12 h "10:35:15 PM"), the connected-at and echo-sample tooltips, the tree's last-connected hint, block and transcript tooltips, privacy, audit and egress lists, the file list and the catch-up row. A unit test fails on any hand-made clock formatting in the renderer. · Network engineers read device clocks, syslog and NTP time in 24 h; a "10:35 PM" beside "22:35:02 UTC" reads as two times. Day and month names still follow the locale. · "Locale-aware" in the brief could mean honouring a 12 h locale. I chose consistency with device output; the existing tests already pinned 24 h. The audit date filter still compares ISO dates internally.

**Icon scale.** Tokens `--icon-chrome` 16, `--icon-inline` 14, `--icon-status` 12, stroke 1.5 at 16 and 1.75 at 14 and 12, applied by the global `svg.lucide` rules whether the size is on the icon or set by a parent's `[&_svg]:size-*`, and to everything in the status bar. · Thin 1.5 strokes at 12 px looked faint next to 11 px text. · Removed: four 10 px Checks drawn at stroke 3 inside hand-made check boxes, now `CheckMark` (the design Checkbox's own mark, 14 px); the per-line proposal tick box grows from 12 to 14 px to match. Square 28 px icon buttons (`Button size="icon"`: the title bar's split and new buttons, dialog toolbars) now draw the 16 px chrome icon; the sweep on the main window had found 34 icons at 14 px and only 3 at 16. The 24 px `icon-sm` actions in panel headers keep 14 px: at 24 px a 16 px glyph crowds the hover fill. Not sure about this one; the owner may want the sidebar header actions at 16. Kept: the 10 px hand inside the 14 px approval disc (`.icon-micro`, stroke 2), because it is a glyph inside a badge, not a standalone icon. The `strokeWidth` props were dead code: the CSS rule always won. A test keeps them out. The 20 px heading icons (launcher, screen questions) stay at the default stroke.

**One button per role.** Reject and Cancel: `secondary`. Approve, Confirm, Apply, Run on N: `primary`. A disruptive run after the typed hostname: `danger-solid` (proposal and snippet alike). Red (`danger`) only for delete, discard, stop and close-a-live-session. · The config proposal's Reject was red, the snippet's Cancel a ghost, and Approve was green on one card and accent on the next; one role, one look. · Roll back in the change panel is secondary and Confirm primary in every state (it was red after a failed verification); the red "not verified" label still says it failed, and focus still lands on Confirm as before. I tried making Roll back primary when unverified, but that gave Confirm two looks and left focus on the now-secondary button, so I reverted it. · Not sure about: send-to-many with a configuration change no longer paints Start red. The tick (ConfirmCheck) is still the gate and the guard still refuses disruptive lines to many devices, so safety is unchanged; only the colour changed. Connect all and Insert line no longer inherit the red confirm.

**Control states.** Input and Select gained hover and disabled looks, SelectMenu a disabled fill, Toggle a hover and a disabled track (no opacity, per the contrast test), Segmented hover and press tints and truncating labels. Menu items and tree rows already had all four; tree rows now use the inset ring token. · "Every control has hover, focus-visible, active and disabled" was true for Button only. · One Segmented look: the persona header's scope switch no longer restyles its segments (`[&>button]:block`), so it matches the device panel tabs and Diagram/List.

**Markers.** All 21 `TODO(batch1)` markers are resolved (the brief said 14): `disabledReason` on six buttons, `text-title` on three headings, the card radius, the ring token, a new `--animate-scale-in` token, the shared cross-fade, spring timing in the assistant motion helpers, the history chip width in CSS, the Kbd colour in `commandRow`, and design Checkboxes for the SSH options. `lib/disclosure` re-exports `design/Disclosure`, and its two callers use the design one. · The design Disclosure keeps its body mounted while closed, so the session form's Advanced fields keep their values. · The device panel's Start watching swaps between an enabled button with a "where it runs" tooltip and a disabled one with `disabledReason`, so the DOM changes shape when it enables (focus is in the command field then).

**Latency.** `node bench/run.mjs --grep latency` before the first commit and after the last; numbers in the foundation report. Nothing in this step touches the terminal I/O path.

