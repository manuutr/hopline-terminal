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

_Next step: a fresh capture of current main, used as a network engineer would use it._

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
