# Liveness and inline AI (1.4)

The owner wants Netaira to feel like 2027 software: alive, and with AI close to the work. This builds on [PREMIUM-POLISH.md](PREMIUM-POLISH.md). The rules in [VISUAL-DIRECTION.md](VISUAL-DIRECTION.md) still hold. There is one teal accent. Nothing uses sparkles or emoji. Since 1.4 the AI presence surfaces here (the live orb, the inline chips, the composer focus ring and the "assistant at the wheel" rail) use the AI hues and liquid glass under the limits in [VISUAL-DIRECTION.md, "AI colour and glass (1.4)"](VISUAL-DIRECTION.md#ai-colour-and-glass-14). Safety surfaces are the loudest thing on screen. The terminal text never moves; chips and bars are chrome laid over it.

## What "alive" means here

- **Real data only.** Liveness comes from transport, prompt and block events (DESIGN.md §3). Nothing animates without a change behind it. A number ticks because time passes. A dot appears because a command finished.
- **Change of state over constant motion.** A running timer becomes "done 0:41" and fades. There are no spinners where a timer or a verb can say more.
- **AI is one click away, never uninvited.** Detection is local: regex, prompt state, block state. Nothing reaches a model until the user clicks. All requests go through the existing masking, egress log and approval flow.
- **Quiet by default.** There is at most one proactive chip per tab. A suggestion kind is not offered again for 10 minutes after it is dismissed, and is switched off after three dismissals. Settings › Assistant has a switch for inline hints. No chip appears while the user is typing at the prompt.
- **Per engineer, per session.** Nothing in this pass is fleet-wide or a dashboard. That boundary belongs to a separate product.

## Features and owners

| # | Feature | Owner |
|---|---|---|
| 1 | **Running-command timer.** The connection strip shows `show tech · 0:07` once a command has gone 2 s without a prompt, ticking every second. It freezes as `done 0:41` for 4 s, then fades. | Liveness |
| 2 | **Finish dot on background tabs.** A command of 10 s or longer that finishes in an unfocused tab marks it with a still teal dot. The tooltip reads "Finished in 1:12". Focusing the tab clears it. | Liveness |
| 3 | **RTT sparkline.** The last 60 echo samples form a 48×12 px line in the status bar and the connection details. The line is muted and only the newest point is teal. | Liveness |
| 4 | **Focused-tab vitals in the status bar.** The CLI mode (exec, privileged, config), uptime, an activity blip, and the syslog alert count with its jump. These exist today, but only in the hidden sidebar. | Liveness |
| 5 | **Catch-up row.** Returning to a tab after 2 minutes away with new output shows `Since 14:02 · 412 lines · 3 syslog (1 sev-3)` above the terminal, with **Summarize** and dismiss. | Liveness |
| 6 | **Assistant at the wheel.** While the assistant drives a tab, a 2 px rail in the AI hues (teal before 1.4) runs down the pane edge, with `Assistant running show …` in the strip. Esc in the terminal stays the device's; **Stop the assistant** (`Mod+.`) stops the run from the terminal (decided in the UI consistency round; see docs/BACKLOG.md). | Liveness |
| 7 | **Error chip.** A block whose output has a CLI error gets an always-visible `Explain · Fix` chip at the error line (not only on hover). Explain asks why. Fix asks for a correction, which arrives as a normal proposal. | Inline AI |
| 8 | **Selection chip.** Selecting one or more full lines and holding still for 300 ms shows `Ask · Explain` at the end of the selection, with the popover motion. | Inline AI |
| 9 | **Suggestion governor and setting.** The rules above, shared by chips 5, 7 and 8. | Inline AI |
| 10 | **Explain intents.** `netaira:explain` carries `intent: 'explain' \| 'why-error' \| 'fix' \| 'summarize'`. Each intent gets its own prompt, and the user's question is shown as typed. | Assistant |
| 11 | **Live status line.** The thinking dots are replaced by `● Reading show ip bgp summary on R1 · 4.2s · Esc to stop`. The verb comes from the current step, and the timer updates every 100 ms. | Assistant |
| 12 | **Step timeline.** Each tool step is a 28 px row with ○ ● ✓ ✕ ⏸, the command, the device, the duration and the bytes. Read-only steps start collapsed. Proposals and blocked steps start expanded, with the guard's reason. Fleet uses the same rows and the same streaming answer as the panel. | Assistant |
| 13 | **Watch that breathes.** A countdown to the next read, a one-shot mark when a read lands, numeric deltas with a sparkline, and **Ask AI** on Watch changes and the Change check report. | Device |

## Deferred

Citations from answers back to terminal lines, the inline `@ai` command card, next-check ghost text, a change-verify countdown and streaming proposals. These are logged in docs/BACKLOG.md.
