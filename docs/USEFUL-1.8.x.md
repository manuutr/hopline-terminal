# 1.8.x "as useful as possible" pass

Goal set by the owner on 2026-12-03: make Netaira as useful as possible. The work is on the local branch
`useful-1.8.x` (worktree `../netaira-useful`). It isn't pushed, merged or released until the owner says so.

**Selection rule** (from ROADMAP.md): a change belongs here if it makes a device easier to understand, a
finding easier to verify, or a change easier to review. Fixes to features that already ship rank first.

## The list and the bar for done

| # | Item | Done when |
|---|---|---|
| 1 | Divider toggle desync (shipped broken since 1.5.0) | The sidebar/assistant test in `e2e/a11y-dividers.spec.ts` runs again without `fixme` and passes 5 times in a row |
| 2 | C14: the block toolbar floats over output | Output under the toolbar stays readable; a test pins it |
| 3 | C11: terminals squeeze to ~110 px at 1100 px with three panels | A layout rule keeps each terminal usable; decision recorded |
| 4 | Idle caret stops blinking (`data-idle` exists, never set) | caret.ts sets it after idle; unit test |
| 5 | `Mod+.` to stop shown in the "Assistant running" strip | The strip shows the user's real binding |
| 6 | Images in the workspace chat | Paste/drop/attach works there as in the device chat; policy key honoured |
| 7 | Privacy: VLAN names, Junos LLDP system names, `<hostname> uptime is` masked | Synthetic fixtures show what disappears and what stays usable |
| 8 | Citations from answers back to terminal lines | An answer's evidence can be jumped to (scoped after 1–7) |

Every step: `npm run typecheck`, `npm test`, `npm run build`, the e2e specs it touches (never
`p8-security`). Nothing weakens the guard, read-only, redaction or the egress log.

## Left for the owner

Anything that needs real hardware, signing credentials or the Mac/Windows pass.

## Progress

- **1. Divider toggle desync: done.** It failed 12 of 15 runs under full CPU load, at lines 75 and 92. After the fix, all 3 divider tests passed 10 times each under load (30 runs), and 45 panel-related e2e tests pass.
- **4. Idle caret: done.** After 5 s with nothing typed or printed the caret stops blinking (`caret.ts` sets `data-idle`). An e2e test checks it.
- **5. Stop hint: done.** The strip shows the user's Stop Aira key while she thinks or works, outside the live region. Checked in `activity.spec.ts`.
- **7. Privacy aliasing: done.** VLAN names, the Junos LLDP system name and `uptime is` hosts are masked. Checked against every `show vlan`, `show vlans`, LLDP and `show version` parser fixture: NX-OS "Kernel/System uptime is", stock and one-word role VLAN names stay.
