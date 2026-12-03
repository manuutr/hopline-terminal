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
- **3. C11: done.** (After a screenshot check, the panel that just opened also shrinks to its minimum when hiding the sidebar isn't enough: 110 → about 260 px per pane at 1100 px with every panel open.) The rule: when opening the device panel or Aira's panel leaves a visible terminal pane under 300 px (`MIN_PANE_PX`, about 38 columns), the session sidebar collapses and a toast offers **Show**. It runs only when a panel opens, never on a window resize or when you reopen the sidebar. Why the sidebar: you don't need it while working in a session, it is one key away, and the panel you just opened is what you asked for. The rule measures the narrowest pane, not the column: at the default 1440 px, three panels leave one terminal at about 420 px, which is fine. Checked by `e2e/make-room.spec.ts`.
- **2. C14: kept, decided.** The block toolbar already never covers the command. It sits on the prompt row, above the block, or below the command, and it appears only on hover or focus. Docking it outside the terminal would take a row from every pane for a hover affordance. It matches Warp's block actions.
- **Not done, on purpose: shell prompts** (NX-OS `bash-4.4#`, IOS `(tcl)#`). They only matter after the user has typed `run bash` or `tclsh`. A real fix needs a `shell` mode across cli-model and the guard; it stays in BACKLOG.
- **8. Citations: done (device chat).** An inline code span in an answer that matches a line in the session's terminal becomes a **Show in terminal** link: spacing and case are ignored, and it needs at least 8 characters within the last 5,000 rows. Clicking it brings the tab forward, scrolls the line to the middle of the view and selects it. The system prompt now asks for exact quotes in backticks. No model or IPC changes: the match is made locally against the buffer the user already sees.
- **6. Images in the workspace chat: done** (background agent, reviewed). It has the same IPC schema and limits as the device chat. The `assistantImages` policy lock is checked first, then the bytes, and a non-vision model is refused before anything is sent (history included). The newest 8 images are kept. The egress log stores placeholders. The composer controls are shared in `ImageAttachments.tsx`. The capture chat is still open.
- **Neighbor view on IOS XR, AOS-CX and VRP: done** (background agent, reviewed). It reads LLDP detail, grounded in the parser fixtures; the simulator got the detail commands. Separately, a privacy fix: a port description that is only an interface name is no longer aliased (it rewrote `GigabitEthernet1/0/1` everywhere). Circuit IDs are still masked.
- **Review fixes before handing over:**
  - VLAN and Junos LLDP tables end at the first line that isn't a row (a prompt no longer turns `ip` into a label).
  - The citation cache is invalidated on every write, and a click re-reads the buffer.
  - Make-room re-checks after Aira's view transition, and has its own e2e test.
  - The terminal no longer takes focus back a frame after a zoom or tab switch. That race made the pane-divider test fail about 1 run in 12 on Linux, and it is the likely cause of the Windows `fixme`.

## Left for the owner

- **Review and release.** Everything is on the local branch `useful-1.8.x`. It isn't pushed. The release would be **1.8.1**: a patch, as the owner asked, with no minor bump.
- **Live model eval** (`NETAIRA_EVAL_LIVE=1 npm run eval`, paid) after the system prompt now asks for exact quotes in backticks. It wasn't run. The scripted baseline passes.
- **Windows:** lift the pane-divider `fixme` once a Windows run passes.
- **Real devices:** LLDP on IOS XR, AOS-CX and VRP has only been checked against fixtures and the simulator.
