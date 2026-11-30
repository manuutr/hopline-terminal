# Ask Hopline: the summon bar (1.4)

Ask Hopline is the assistant you call up over the terminal and that answers in place, without the docked panel. It builds on [LIVENESS-AI.md](LIVENESS-AI.md), and the rules in [VISUAL-DIRECTION.md](VISUAL-DIRECTION.md) still hold.

## Shortcut

The action is `ai.summon`, titled "Ask Hopline". It is in the palette, the AI menu (**Ask &Hopline**) and Settings › Keyboard.

The default key is **Mod+L**: Ctrl+Shift+L on Windows and Linux, ⌘L on macOS.

**Mod+Space** was the first choice, but it cannot work on either platform:

- On Windows and Linux, Mod adds Shift, which gives Ctrl+Shift+Space. The keymap rules (`reservedReason`) keep that for the device, because Ctrl+Space is NUL. `test/default-keys.test.ts` would fail on it.
- On macOS, ⌘Space is Spotlight, and the OS takes it before the app sees it.

**Mod+L** is free in the keymap and on both platforms, and it is not a device key. It is also the key people already press to focus a browser's location bar.

The key toggles the bar. A second press closes an open bar, and it brings back a collapsed one.

The optional trigger, **double-tap Ctrl** (⌘ on macOS), is off by default. Turn it on with Settings › Assistant › **Double-tap Ctrl to ask**. It is a per-machine preference, applied at once, as Inline hints is.

`features/summon/doubletap.ts` is a pure state machine. A tap counts when:

- the modifier is pressed on its own, with no other modifier;
- each press lasts 300 ms or less;
- the second press comes within 300 ms of the first;
- no other key comes between the taps.

Auto-repeat changes nothing, and a pointer press or a blur starts the count over. The window-level listener only observes: it never prevents a key, and a bare modifier sends no bytes to the device.

## The bar

The bar floats over the focused pane, centred on it and 18% from its top, 560 px wide at most. It uses the dialog surface: `bg-overlay`, `shadow-dialog` and `rounded-xl`, with the `.hop-pop` entrance.

It is not a modal. There is no scrim, the terminal stays visible, and the bar is a labelled region, not `role=dialog`. Other shortcuts keep working while it is open.

The bar is bound to the tab and pane it opened over. It does not follow focus. If another tab or pane takes focus, a running answer collapses to its status line, and any other bar closes. It also closes when its tab closes. Insert and Esc therefore never act on a terminal that is not on screen.

The input takes focus as soon as the bar is placed. For its first half second it also takes focus back from a terminal refocus that was queued before the bar opened, so an Esc or a question typed straight after the shortcut goes to the bar, never to the device.

The chips are derived by `chips.ts`, a pure function, from a snapshot taken when the bar opens. The terminal keeps its selection after focus moves to the bar. The "Last:" chip stays current until the first question is sent, because a block closes only when the next prompt arrives, which can be a moment after the bar opened.

| Chip | Example | Removable |
|---|---|---|
| Device | `core-sw1 · priv · Cisco IOS-XE` | Yes |
| Selection | `3 lines selected` | Yes |
| Last command | `Last: show ip bgp sumary (error)` | Yes |
| Read-only | `Read-only` | No |
| Unknown platform | `Platform unknown — AI commands blocked` | No |

The state chips are quiet. The unknown-platform chip uses the warn colour, as it does elsewhere.

A chip is removed with its ×, or with Backspace on an empty input.

- **Without the device chip**, or without a connected tab, the question goes to the workspace chat (`askWorkspace`): Hopline help and general networking questions. That path does not stream, and its answers have no command rows.
- **The selection and the last block** go in `ask`'s `selection` argument, never in the prompt. Main frames that argument as untrusted terminal output and redacts it. The text is scrubbed first, through the same `askable()` and `askText()` paths as every inline ask.
- **Attachments are sent once.** A follow-up does not attach them again.

Without a model, the bar shows one line, "Connect a model to ask Hopline.", and a button that opens the panel's setup. With a tab, that is the device chat's setup; without one, it is the workspace chat's.

## The answer card

The card grows under the bar: its grid rows go from `0fr` to `1fr` over `--dur-base`. The scroll area is capped at 50vh (less when the pane sits low) and follows the answer with `useStickToBottom`.

It shows the same pieces the panel does: the user line, `LiveStatus` while the run is going, a `StepRow` for each step, `StreamingAnswer` while streaming, then `Markdown` and the run summary.

The thread is the tab's own thread, asked through the same `ask` and run on the same main loop. The panel therefore shows the whole conversation, and **Continue in panel** opens it there.

### Command rows

Asked from the bar, `AgentRequest.summon` adds a few lines to the system prompt. The model is asked to put commands for the user in one ```` ```cli ```` fence. After the final answer, main extracts the commands (`shared/cli-extract.ts`, which suggest mode uses too) and classifies them with the guard. It then emits them as the tab's suggestions.

The card turns the fence into monospace rows. `commands.ts` gates each row:

- **Insert** types the line at the prompt without Enter, through the terminal's own paste path, so paste classification applies. Insert is not offered for a line the guard blocks, a line that is not printable, or a tab that is not connected. In read-only mode it is offered only for lines the guard classified as a read.
- **Run** is offered only for a line main classified as a read. It runs by id through `runSuggestion`, with the guard and the audit log applied. The renderer never sends command text to run. A configuration or disruptive line, or a line main did not classify, gets Insert only.
- **Review change** appears on a proposal row as soon as the proposal arrives, even while the run is still waiting. It opens the panel and focuses the proposal card. The card never shows Approve.
- **Continue in panel** and **Copy** are in the footer. After a Run, **Explain the output** asks a follow-up. Both Run and Explain the output keep the keyboard in the bar, so Esc can still stop the run.

A side effect: a summon answer's suggestions also show in the panel's thread, as suggest mode's list does. They run through the same path.

## Keys and the outside-click model

| State | Esc | Click outside |
|---|---|---|
| Idle, nothing asked | Close, focus the terminal | Close (the draft is kept for this tab) |
| Running | Stop the run (`cancel`); ⌘. or Ctrl+Shift+. too | Collapse to a status line |
| Waiting for approval, or applying | Collapse; the run keeps waiting for the panel | Collapse to a status line |
| Answered | Close, focus the terminal | Close; the answer stays in the thread |

A click outside never loses a run that is still going. The collapsed bar is a single line in the same place:

- while the run is going, it shows the `LiveStatus` verb and timer;
- once the run ends, it shows "Answer ready";
- it has **Show** and × buttons.

The shortcut also brings the full bar back.

Typing again after an answer asks a follow-up on the same thread.

## Edge presence

While the bar is up, a 1 px accent line traces the pane's border. It is drawn as SVG strokes on a `<rect>` the size of the pane (`SummonEdge.tsx`, mounted in `PaneSlot`). The rect uses `pathLength="100"`, so dash lengths are a share of the perimeter at any pane size.

| Phase | What shows |
|---|---|
| Listening | A still ring at 35% opacity |
| Thinking | The ring at 18%, with a 6% bright head and a 16% tail at 40% opacity. The tail is the opacity falloff along the segment. They travel together once around the perimeter every 2.4 s, linear. |
| Answered | The ring goes to full opacity, then fades out over `--dur-slow` |

**How this follows the no-glow rule:**

- One colour (`--c-accent`) and one 1 px width.
- No blur, `box-shadow`, gradient or second colour.
- Only `stroke-dashoffset` and opacity animate, in CSS, never JS frames.
- The SVG is `pointer-events: none`, so it never covers the terminal.

Under reduced motion, from the media query or `[data-reduce-motion]`, the segment is hidden rather than frozen. Thinking shows the still ring, and the answered fade is skipped.

The "assistant at the wheel" rail is unchanged. It still shows on the left edge while the assistant drives the tab, and the travelling segment is only for the summon.

## Safety

- No new path runs configuration.
- Run is the existing suggestion path: reads only, by id, through the main-process guard and audit.
- Proposals stay in the panel's approval flow.
- Prompts and attachments go through the same masking and egress log as the panel, because they use the same IPC.
- Read-only mode is respected.

## Deferred

Voice input is logged in [BACKLOG.md](../BACKLOG.md).
