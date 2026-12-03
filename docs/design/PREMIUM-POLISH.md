# Premium polish (1.4)

The owner asked for Netaira to feel as premium as Orca: calmer surfaces, crisper overlays, consistent menus and real microinteractions. Orca is a source of craft values (alpha hairlines, neutral greys, scale-from-origin popovers, hover-revealed row actions). It is not a palette or layout to copy. The rules in [VISUAL-DIRECTION.md](VISUAL-DIRECTION.md) still hold: the terminal is the hero, there is one teal accent, safety surfaces are the loudest thing on screen, and there are no gradients, glows or sparkles. The one exception is AI presence surfaces, which since 1.4 may use the AI hues and liquid glass ([VISUAL-DIRECTION.md, "AI colour and glass (1.4)"](VISUAL-DIRECTION.md#ai-colour-and-glass-14)). Menus, the palette and dialogs stay solid.

## Decisions

| Topic | Decision | Why |
|---|---|---|
| Surface layers | Since 1.8 the panels are inset cards on a darker app base ([VISUAL-DIRECTION.md, "Inset panels (1.8)"](VISUAL-DIRECTION.md#inset-panels-18)); what follows still holds inside them. Terminal stays the same colour as the canvas (principle 1). Side panels stay one background step off the canvas with **no** divider line where the step already separates them (principle 2). Dark neutrals move from blue-tinted to near-neutral greys with a faint cool cast. The canvas stays `#0d0e10`; the window background and the fallback terminal palette in the main process share it. | Neutral greys are most of what makes Orca read as premium. The terminal-as-hero rule is what makes Netaira a terminal. |
| Borders | Alpha hairlines only (`white/7` line, `white/12` strong in dark). Overlays get their edge from the shadow ring, never from a `border` on top of it. | The double edge on menus and toasts was the most visible inconsistency. |
| Overlay edge highlight | A 1px inset top highlight (`white/5`) on dark overlays only. No backdrop blur on menus or the palette. | It is an edge, not a glow. Blur makes rows muddy over busy terminal output. |
| Radii | Scale stays 4/6/8/12. Menu items, inputs and buttons use 6. Menus, popovers, tooltips' containers, toasts use 8. Dialogs and the palette use 12. | A slightly softer outer radius with a tighter inner radius is the nested-radius rule (outer = inner + inset). |
| Rows | 28 px everywhere: menu items, session rows, tab rows, settings nav. Backups' 32 px items go to 28. | One density. |
| Press feedback | Rows and menu items: colour only (`active:bg-active`). Buttons: `scale(0.97)` for 100 ms. Never scale rows. | Scaling list rows looks jittery in a dense tool; buttons benefit from tactile feedback. |
| Keyboard highlight | `bg-active` for the highlighted row in every list: menus, select, palette, mentions. `bg-hover` is pointer hover only. | One selection colour. |
| Shortcuts | Plain `text-fg-subtle` right-aligned tabular text in menus; `Kbd` caps in the palette and tooltips. | Matches desktop menu convention; caps are for teaching surfaces. |
| Popover motion | Enter: opacity 0→1, scale 0.97→1, 4px slide from the side it opens on, 150 ms `--ease-out-quint`, from the Radix transform origin. Exit: opacity→0, scale→0.98, 100 ms `--ease-in`. Applies to menus, context menus, submenus, select, popovers, tooltips. | Never scale from 0; exits faster than entries. |
| Dialog motion | Scale 0.97→1 + fade, 200 ms enter, 120 ms exit. Scrim fades 150 ms. | Existing timing, now from the centre with a scale instead of a drop. |
| Palette | Opened by keyboard dozens of times a day, so 120 ms fade + scale 0.98→1 only. Closing with Escape fades out. Running a command closes it at once so a dialog the command opens keeps Escape (BACKLOG). The Ctrl+Tab cycler uses the same motion. | Fast enough to never feel in the way. |
| Tooltips | 500 ms first delay, instant for the next within 300 ms. Native `title` attributes on interactive chrome become `Tooltip`. | Consistent, themed hints. |
| Hover-reveal | Row actions (session connect/more, tab close) fade in over 120 ms on row hover, stay visible on keyboard focus (`:focus-visible` on session rows, `:focus-within` on tabs) and while their menu is open, and are always visible when `(hover: none)`. | Quiet by default, discoverable on intent. |
| Collapsibles | `.hop-collapsible` animates height + opacity (200 ms open, 160 ms close) for Radix Collapsible content. The session tree stays a flat list (its a11y and drag rely on it), so folders animate rows in and out and rotate the chevron over 150 ms. The sidebar and the assistant dock open and close as one View Transition (see Motion (1.4)). | Nothing in the chrome should snap. |
| Toasts | Netaira motion tokens instead of Sonner's defaults, 8 px radius, shadow ring only, one surface step lighter than the canvas. | Crisp floating card. |
| Scrollbars | 6 px thumb, `fg-subtle/28`, `/48` on hover, transparent track. | Quiet. |
| Theme swap | Transitions are disabled for one frame while the theme class changes. | Avoids staged colour changes. |
| Reduced motion | Every new animation honours both `prefers-reduced-motion` and `[data-reduce-motion]`. Reduced motion is not "off": nothing moves, scales or slides, and a surface that appears or leaves (popovers, dialogs, the scrim, the palette, a disclosure body, a card arriving) cross-fades in 120 ms (`--dur-fast`, linear) instead. Colour and opacity changes still ease, so state changes still read. Loops stop. | Motion that moves can make people ill; a change that pops in with no transition is hard to follow. A short fade keeps the cause visible without movement. |
| Light / contrast themes | Every token change ships for light, dark and both high-contrast themes, and `test/design-tokens.test.ts` contrast checks must pass. | Orca's values are dark-only. |

## Motion (1.4)

The owner asked for more motion. The rules stay: the terminal text never animates, chrome moves by transform, opacity, clip-path or a registered `@property` only, exits are shorter than entries, nothing scales from 0, and every animation has a reduced-motion path (`prefers-reduced-motion` and `[data-reduce-motion]`). Keyboard surfaces used dozens of times a day (palette, tab switching, Ctrl+Tab) are unchanged.

| Moment | Motion | Where |
|---|---|---|
| View Transitions | `viewTransition(kind, update)` sets `<html data-vt=kind>` and runs the update inside `document.startViewTransition`, with `flushSync`. It runs the update directly under reduced motion, without the API, or when nested in another transition's update. The terminal area is the `hop-main` group: its old image (a frozen xterm) is hidden and its new image is live and unscaled, so the terminal is never a stale or stretched snapshot. | `design/view-transition.ts`, `styles/motion.css` |
| Assistant dock, sidebar | One transition. The panel takes its final width in a single step (the terminal refits once per toggle, measured by the capture spec), and its contents slide 18 px and fade above the live terminal: 200 ms ease-out-quint in, 120 ms ease-in out. `data-shown` lags the store until the update, so the old state is captured. | `AppShell.tsx` |
| Continue in panel | The summon card and the assistant thread share `hop-handoff`. The group morphs over 320 ms and the images are clipped, not scaled. | `Summon.tsx` |
| Pane zoom | A clip reveal, never a slide. Zooming in, the live full-size pane is revealed from its old box; zooming out, the old image is clipped down onto the pane's new box. 200 ms. | `lib/pane-motion.ts` |
| New split pane | A clip-path wipe from the divider side, 200 ms. The terminal is already at its final size. Only a pane id that a known workspace has never shown wipes, so tab switches, unzoom and restored layouts do not. | `lib/pane-motion.ts`, `TerminalArea.tsx` |
| Closing pane | Fades out over 120 ms above the panes that take its space. | `lib/confirm.tsx` |
| Theme | Picking a theme in Settings previews it live: a circular `clip-path` reveal of `::view-transition-new(root)` from the clicked option, 400 ms ease-out-quint, over a still image of the old theme. The new image is live, so the terminal repaints in place. Closing Settings without Save restores the saved theme. Under reduced motion the swap is instant. | `design/theme.ts`, `SettingsDialog.tsx` |
| Tab rows | A new row slides 4 px and fades in (200 ms). A removed row leaves an inert face that folds and fades in 160 ms while the rows below glide up (FLIP). The gap closes with transforms; no row's height animates. Reordering is FLIP on the spring. The open-connections drop line moves by `translateY` on the spring. The session tree's drop line is still drawn per row. | `design/useListMotion.ts`, `OpenConnections.tsx` |
| Connected | The status dot rings once: a 1 px ring grows from 45% and fades, 320 ms, in the accent colour; a reconnect rings in the ok colour. Only a state change rings, never a mount. The ring has no fill, so nothing stays in `getAnimations()`. | `design/Badge.tsx` |
| Connect bar | When the tab connects, the bar fills to 100% and fades over 320 ms. A 360 ms timer removes it, never `animationend`. | `ConnectionStrip.tsx` |
| Numbers | `Roll` plays `roll-value` (120 ms) when a value changes, never on first render. It is used for RTT, the alert count, uptime minutes (not seconds), Watch deltas, the catch-up row and the Fleet counts. | `design/Roll.tsx` |
| Launch | Once per app start, the title bar, sidebar, terminal area and status bar settle in 40 ms apart, 240 ms each: opacity plus 4 px. The terminal area only fades, and its text does not move. It is skipped on reload (`sessionStorage`), in e2e runs (`netaira.testMode`) and under reduced motion. The fill is `backwards` only. | `AppShell.tsx` |

`e2e/capture/motion.capture.shots.ts` pauses every animation, including the View Transition pseudo-elements, and steps it through 0, 15, 35, 60 and 100% for the dock, a split, zoom in and out, a tab removal and the theme reveal. It captures each under both normal and reduced motion. Under reduced motion it asserts that no View Transition starts.

## Phases

1. **Foundation** (one agent, merged before anything else): `styles.css` tokens and keyframes, `design/*` primitives: `Menu.tsx` (exit, origin, sliding highlight moved in from MenuBar, check items, chevron), new `Popover.tsx`, `Tooltip.tsx`, `Dialog.tsx`, `CommandSurface.tsx`, `SelectMenu.tsx`, `Button.tsx`, `Kbd.tsx`, `DataTable.tsx` menu migration, toast styling in `main.tsx`, scrollbars, theme-swap guard.
2. **Feature passes** (three agents in parallel, strict file ownership, no edits to `styles.css` or `design/*`):
   - **Menus and overlays**: FilesPanel, BackupsDialog, ButtonBar, TerminalView (context menu, find bar), ConnectionDetails, MentionList, MenuBar.
   - **Workspace chrome**: SessionTree, OpenConnections, TitleBar, StatusBar, AppShell, TabCycler, SessionSwitcher.
   - **Dialogs and panels**: SettingsDialog and its sections, CommandPalette, QuickConnect, WorkspaceTour, AiPanel, ProposalCard, MultiDialog, ImportWizard, ImportReview, WorkspaceTools, remaining hard-coded colours.
3. **Review**: recapture, compare before/after, motion review, a11y suite, bench, docs images.

## Definition of done

- `npm run typecheck` and `npm test` pass.
- `a11y-axe`, `a11y-keyboard` and `a11y-dividers` e2e specs pass.
- No raw hex in components, no `transition-all`, durations and easings from tokens.
- Reduced motion honoured through the media query and `[data-reduce-motion]`: a 120 ms opacity fade instead of movement, never an abrupt swap for a surface that appears or leaves.
