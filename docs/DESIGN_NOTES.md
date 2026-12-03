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
| G15 | P3 | Platform chips borrow the accent (EOS) and warning (FortiOS) colours. | `styles.css:783` | open |
| G16 | P3 | Monospace is used for labels (chips, "cloud", "priv", RTT, pills): 204 uses in 70 files. Times mix 12 h and 24 h. | — | open |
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
