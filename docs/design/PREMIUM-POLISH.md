# Premium polish (1.4)

The owner asked for Hopline to feel as premium as Orca: calmer surfaces, crisper overlays, consistent menus and real microinteractions. Orca is a source of craft values (alpha hairlines, neutral greys, scale-from-origin popovers, hover-revealed row actions). It is not a palette or layout to copy. The rules in [VISUAL-DIRECTION.md](VISUAL-DIRECTION.md) still hold: the terminal is the hero, there is one teal accent, safety surfaces are the loudest thing on screen, and there are no gradients, glows or sparkles. The one exception is AI presence surfaces, which since 1.4 may use the AI hues and liquid glass ([VISUAL-DIRECTION.md, "AI colour and glass (1.4)"](VISUAL-DIRECTION.md#ai-colour-and-glass-14)). Menus, the palette and dialogs stay solid.

## Decisions

| Topic | Decision | Why |
|---|---|---|
| Surface layers | Terminal stays the same colour as the canvas (principle 1). Side panels stay one background step off the canvas with **no** divider line where the step already separates them (principle 2). Dark neutrals move from blue-tinted to near-neutral greys with a faint cool cast. The canvas stays `#0d0e10`; the window background and the fallback terminal palette in the main process share it. | Neutral greys are most of what makes Orca read as premium. The terminal-as-hero rule is what makes Hopline a terminal. |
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
| Collapsibles | `.hop-collapsible` animates height + opacity (200 ms open, 160 ms close) for Radix Collapsible content. The session tree stays a flat list (its a11y and drag rely on it), so folders animate rows in and out and rotate the chevron over 150 ms. The sidebar fades its contents, then collapses 120 ms later, like the assistant dock. | Nothing in the chrome should snap. |
| Toasts | Hopline motion tokens instead of Sonner's defaults, 8 px radius, shadow ring only, one surface step lighter than the canvas. | Crisp floating card. |
| Scrollbars | 6 px thumb, `fg-subtle/28`, `/48` on hover, transparent track. | Quiet. |
| Theme swap | Transitions are disabled for one frame while the theme class changes. | Avoids staged colour changes. |
| Reduced motion | Every new animation honours both `prefers-reduced-motion` and `[data-reduce-motion]`: opacity-only or instant. | Existing rule. |
| Light / contrast themes | Every token change ships for light, dark and both high-contrast themes, and `test/design-tokens.test.ts` contrast checks must pass. | Orca's values are dark-only. |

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
- Reduced motion honoured through the media query and `[data-reduce-motion]`.
