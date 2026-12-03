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
| G2 | P1 | Aira is a static 28 px image. The empty state uses a generic icon. She has no visible states: offline is a bare red dot, and "waiting for you" and "done" don't show. First run never introduces her. | 17, 18, 20, 21 | fixed (Track B): animated `Aira` from one state machine; header, empty states, setup |
| G3 | P1 | A proposal shows only the added lines, with no before/after against the running config. | 22, 40 | fixed (Track B): before/after against the running config, interface stanzas on IOS-family, NX-OS, EOS, ASA, AOS-CX |
| G4 | P1 | Turning read-only on leaves a pending card armed. Main does refuse at run time, but the card still offers Approve or Run disruptive. | 25, 26; `ProposalCard.tsx` | fixed (Track B): Approve and Run disruptive disabled, "Allow changes" link, Aira read-only |
| G5 | P2 | The provider health dot is the same red as "session lost", has no words, and the provider name is cut to "cloud". | 27, 38; `TrustBar.tsx:79` | fixed (Track B): words and one fix; warn colour unless unreachable; provider name at narrow widths |
| G6 | P2 | A quick connect stays named `admin@127.0.0.1:42173` after the device announces its hostname, and is cut at 900 px. | 06, 36 | open |
| G7 | P2 | Reconnect and auth failure are noisy. The strip shows a spinner and a ring. The terminal prints "Connection lost: connection lost." and one failure line per retry, never "Reconnected". The password dialog stacks over the quick-connect panel. | 13–16 | open |
| G8 | P2 | Onboarding has three systems, and its progress ring looks like a spinner. | 01–04 | partly fixed by the dialogs batch (one flow, pips). Aira's introduction is still missing. |
| G9 | P2 | The status bar has up to 13 items, 9 of them unlabeled abbreviations. It leads with `admin@127.0.0.1:44279`, not the device. | 35, 36 | open |
| G10 | P2 | Read-only shows twice permanently (header and status bar), and the toast lands on its own confirm popover. | 25–27, 37 | fixed (Track B side): header switch removed, lock badge on Aira, toast never over the confirm. Status bar is Track C |
| G11 | P2 | Settings mix Cancel/Save with "saved at once". | 33, 34 | fixed by the dialogs batch |
| G12 | P2 | Device-panel reads (CDP/LLDP and snapshots) scroll the user's live terminal away. | 28, 29 | open |
| G13 | P2 | Four names for the assistant (AI panel, Ask Netaira, Assistant, Ask AI), inconsistent chord shapes, and no `?` to open the shortcut sheet. | 32, 36 | open |
| G14 | P3 | One session can show three times in the tree: Favorites, Recent and its folder. | 07 | open |
| G15 | P3 | Platform chips borrow the accent (EOS) and warning (FortiOS) colours. | `styles.css:783` | fixed (foundation): one neutral `PlatformChip` |
| G16 | P3 | Monospace is used for labels (chips, "cloud", "priv", RTT, pills): 204 uses in 70 files. Times mix 12 h and 24 h. | — | fixed (foundation): labels in the UI face (207 → 186 `font-mono`), one time formatter |
| G17 | P3 | The Open connections count counts rows, not sessions. | 09 | open |
| G18 | P3 | Rejected proposal cards stay fully expanded. | 24 | fixed (Track B): folds to "Rejected · …", opens on a click |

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

### Track B: Aira and the assistant (branch `trackB`, from `ui-polish`)

**One state machine, written as a precedence.** `features/ai/aira-state.ts` derives Aira's state from the run's phase, the last result, a verified change, the provider's health, read-only and the composer. The order, most important first:
1. waiting for your approval (read-only when read-only is on)
2. a command on the device (working)
3. thinking or writing (thinking)
4. just answered or verified (success, 2.4 s)
5. the last run failed or the provider can't be reached (error)
6. a provider problem you can fix (warning)
7. the composer has focus and text (listening)
8. read-only
9. idle

· A run in progress always wins over a resting state, because that is what she is doing; the avatar can never claim a state the assistant is not in. Unit-tested in `test/aira-state.test.ts`. · Not sure about: "thinking" covers "writing the answer" too; there is no writing pose, and a ninth pose would cost another generation.

**Read-only with a pending card shows the read-only pose, not warning.** The brief's table says waiting for approval is warning, and item 5 says the read-only pose. I chose read-only: the card is disarmed, so "needs you" would be wrong. · Not sure about: an engineer might expect the warning face as long as a card is open.

**The lock badge shows in every state, not only the read-only pose.** The read-only pose appears only when nothing else happens, so without the badge read-only would vanish from the panel during every run. · The lock is small (36 % of the avatar) and sits on the corner, so it never hides her face.

**Success has a timestamp of its own.** `lastRun` has no time, so `useAiraState` detects the change (a new answered run, or another verified change) and holds success for 2.4 s. Nothing replays on mount: opening the panel on a finished thread shows idle.

**Listening is one boolean.** The composer sets `focused && has text` only when it flips (`setComposerListening`), so typing never re-renders the panel per keystroke.

**Motion is CSS only, on the compositor.** The poses cross-fade on `--aira-fade` (the slow chrome duration). The other motions:
- success: one breath on `--aira-breath`, plus a check that rises and fades
- listening: a static tilt
- working: a bob, the one loop
- idle: a JS blink every 6 to 10 s, skipped while the window is hidden or motion is reduced

Under reduced motion, the global rule plus `styles/aira.css` leave only the cross-fade and a fading check. · Not sure about: the bob is 4.5 % of her size (about 1 px at 28 px). It shows in the large greeting but is barely visible in the header. That seemed right for "calm".

**Other personas keep their picture.** Only the avatar id `builtin:aira` has the pose art (keyed by id, not name, so a renamed Aira keeps it). Others get a 1.5 px ring in the state's colour, and the same lock. The persona schema is unchanged.

**Large Aira in empty states and setup.** `VISUAL-DIRECTION.md` said mascots appear only where persona avatars do. I widened that to the empty conversation (64 px greeting) and the connect card (28 px), and documented it there. She stays off the transcript, proposal cards and every safety surface. · Not sure about: 64 px may feel big in a narrow panel. It is one constant (`AIRA_HERO`).

**The greeting uses the active persona's name.** "Hi, I'm Aira. Ask about core-sw1." With another persona it says that persona's name, because the header shows that name too.

**Read-only shown once (G10).** The header switch is gone; the status bar's control is the one switch (Track C owns it). In the panel, read-only is shown in four ways:
- Aira's lock
- her pose
- the composer placeholder ("Ask about core-sw1 (read-only)…")
- the persona button's accessible name

The "now read-only" toast has an id and is dismissed when the confirm opens, so it never covers it. The e2e specs that used `ai-readonly` (review-p5, trust-policy, assistant-suggestions, activity) now use the status bar's `read-only-status`, with every assertion kept and one added (the lock is visible). · Not sure about: the placeholder grew a word. A narrow panel truncates the "@ adds devices" hint first.

**Read-only disarms a pending card (G4).** The rules:
- Approve and Run disruptive are disabled with "Read-only is on.".
- The same gate sits inside `answer()`, because Enter in the typed-hostname field calls it.
- Arming restarts when read-only goes off, so a double click on "Allow changes" can't land on Approve.
- The card has one quiet "Allow changes" link that opens the shared `ReadOnlyConfirm`. Under the policy lock it is replaced by "set by your team policy".
- Main still refuses at run time, as before.

Covered by a new e2e test in `proposals.spec.ts`.

**The provider problem is classified by code, not text (G5).** `AiHealth` gained an optional `code` (the existing `AiTestCode`), set in `main/llm/service.ts` and `ollama.ts`. `providerStatus()` maps it to words and one fix:
- "Can't reach Anthropic · Retry"
- "Ollama isn't running · Retry"
- "No API key · Add"
- "Not signed in · Sign in"
- "Model not available · Pick"
- "Vault is locked · Unlock"

Danger colour (and the red dot) only for `network`; everything else is warn. The narrow label now names the provider ("Anthropic", "Ollama") instead of "cloud" or "local". · Not sure about: "Unlock" opens Settings at the API key row rather than the vault unlock dialog. I found no single unlock entry point to call from here.

**The live step timeline (owner item 6).** Consecutive steps of a run are one group on a thin rail (`StepTimeline.tsx`, pure helpers in `timeline.ts`). The live status line moved from under the thread into it, as the rail's last row. While a command runs, that row is the command ("Reading show ip bgp summary on core-sw1"), so the step isn't listed twice. Then it reads "Thinking" or "Writing the answer". When the run ends, the steps that ran fine fold into one line ("Read 2 commands on core-sw1 · 0.8s"), opened with a click. Blocked, refused and failed steps never fold. Waiting for your approval keeps "Show card" and shows no timer (the frozen "0.0s" is gone). · Not sure about: inside the log, the status line scrolls with the thread; stick-to-bottom keeps it in view while you are at the bottom. Its `role=status` sits inside the `role=log` region, as the workspace chat's already did.

**G3: before and after against the running config.** How it works:
- **Where the read happens.** Main reads the stanza in `Proposals.proposeConfig`, after every refusal check and the copied-line scan, just before the card.
- **What it reads.** The command comes only from the stored proposal's own interface heads (`main/agent/stanza.ts`), never from the renderer. There are at most 3 stanzas, and the interface name must be a plain name.
- **Guard and audit.** Each read must classify as `read`, pass the team policy, and go through `term.exec(…, 'read')`. It is audited and shown as a step, and its output passes `untrustedText` (redaction) before it leaves main. The model never sees it.
- **On failure.** Any failure gives "Couldn't read the current config. The lines below are the whole change." The card is never blocked.
- **On the card.** The card shows a "Before and after" section (inline `DiffView`, collapsed to the stanza) above the unchanged tick list. "After" is predicted from the ticked lines (`stanza-diff.ts`: `no X` removes, single-value commands replace, others add) and labelled "after predicted".
- **The switch.** The read is behind `AgentDeps.stanzaReads`, which `main/index.ts` turns on. Existing unit tests that pin the exact device traffic before a decision therefore stay as they were. `test/proposal-stanza-read.test.ts` covers the read with the switch on: read kind, audit, redaction, failure, and read-only refusing before any read.

· Why interface stanzas only: they are the common change, and every IOS-family platform plus NX-OS, EOS, ASA and AOS-CX has a guarded per-interface read. Global lines, Junos `set` lines and others keep the plain lines. · Not sure about:
- The prediction is a model of IOS-style configs. A platform that rewrites lines (abbreviations expanded, defaults hidden) can differ from it, which is why it is labelled.
- The read adds one device round trip before the card.

**Sizes: 22, 28 and 64 px, not the brief's 20, 28 and 56.** The header is 28 px, and 22 px when the panel is narrow: at 20 px the lock badge's minimum of 10 px covers half her face. The empty-state greeting is 64 px, picked by eye next to the two-line greeting; 56 px would also work. `Aira` takes any `size`, so 20 and 56 work if Track C wants them. · Not sure about: whether a 64 px hero is too large in a narrow panel; see `AIRA_HERO`.

**A run that ends in a rejection still gives the brief success beat.** The success beat means "the run finished and answered", and a rejected card ends a normal run with "Not applied.". · Not sure about: an engineer may read the check as "applied". If so, gate `useBlip` on runs whose last proposal was not rejected. That is a one-line change in `useAiraState`.

**The stanza diff does not wrap long lines.** Its height is counted from lines (19 px each), and `DiffView` belongs to backups. Long lines, such as a description or an IP and mask, scroll sideways inside the editor; the tick list below shows each full line. · Not sure about: a `wordWrap` option on `DiffView` would need its own height measurement.

**A rejected card folds to one line (G18).** "Rejected · label the port" (the rationale's first line, else the first non-head command), with a chevron. A click opens it as it was, and the header's "rejected" chip folds it again. The chip is neutral now, not red, because a rejection is a safe outcome.

**One name: Aira.** In Track B's files: the palette actions (for Track C's G13), "Aira can propose changes", "Let Aira propose changes?", and "Aira is read-only. She can read and explain, not change." · The persona menu's accessible name keeps "Assistant persona: …", because the panel's landmark is still "Assistant".

**Skipped / left as is.** These still say "assistant": internal comments, the `aside[aria-label=Assistant]` landmark, and copy in files other tracks own. A contact sheet of the states is made from the pose files plus in-app captures; the design page (`DesignPreview.tsx`) was not touched.
