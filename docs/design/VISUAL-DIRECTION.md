# Visual direction (0.6)

Netaira is a terminal that network engineers keep open all day. The window should look like a well-made instrument: the terminal fills it, the chrome is quiet, and colour appears only when it means something. The reference for feel is a minimal, terminal-first window like Hyper. Nothing is copied from it: no name, logo, assets or layout measurements.

Tokens live in `apps/desktop/src/renderer/src/styles.css`. Components read only the semantic names (`bg-surface`, `text-fg-muted`, `border-line`), never raw hex. This document is the rulebook, and the CSS is the source of truth for values.

## Principles

1. **The terminal is the hero.** It is the largest of three inset panels (see "Inset panels (1.8)"): a rounded card on the app base, with no border that takes pixels and no padding beyond its 8 px. The gaps between panels may cost the grid a couple of columns, never a row at the reference sizes.
2. **Chrome recedes.** The title bar and the status bar sit on the app base, the darkest step. The status bar is 24 px of quiet text in groups. Panels are separated by a 4 px gap on the base, not by lines; inside a panel, rows are separated by 1 px low-contrast lines or a single background step, never both.
3. **Colour means something.** There is one accent, a calm teal, for focus, selection and the active tab line. Red, amber and green mean danger, caution and healthy, and they are never used for decoration. The one exception is AI presence (see "AI colour and glass (1.4)").
4. **Dense and aligned.** Rows are 28 to 32 px, labels align on one column, and every control has the same height (28 px). Information sits in rows, not in cards inside cards.
5. **Terse copy.** Copy is sentence case, says what happens, and has no marketing voice. For example: "No sessions. Press Ctrl+Shift+P to connect."
6. **Safety is never quiet.** Approve and reject, the typed hostname, risk labels, read-only state and "Platform unknown — AI commands blocked" stay the most prominent things on their surfaces. Restraint everywhere else is what makes them stand out.

## Tokens

### Colour

| Token | Dark | Light | Use |
|---|---|---|---|
| `app` | `#08090a` | `#ebebee` | App base: title bar, status bar and the gaps between panels (high contrast `#000000`) |
| `canvas` / `term` | `#0d0e10` | `#fcfcfc` | Terminal panel |
| `surface` | `#131416` | `#f4f4f5` | Side panels (sessions, assistant), one step off the terminal |
| `raised` | `#1a1b1e` | `#ffffff` | Inputs, code wells, hovered tabs |
| `overlay` | `#1d1e21` | `#ffffff` | Menus, popovers, tooltips, toasts, palette, dialogs |
| `float` | `#26272b` | `#f0f0f2` | A layer above an overlay |
| `scrim` | black 50 % | ink 14 % | Behind modal dialogs and the palette |
| `fg` | `#e6e7ea` | `#17181b` | Primary text |
| `fg-muted` | `#a4a7ae` | `#4f535a` | Secondary text |
| `fg-subtle` | `#969aa3` | `#61656d` | Hints, metadata (still ≥ 4.5:1 on every surface, hovered, selected and accent-tinted rows included) |
| `line` / `line-strong` | white 7 % / 12 % | black 8 % / 14 % | Hairlines; `line-strong` is the 1 px ring on floating layers |
| `panel-edge` | white 6 % | black 7 % | The inset ring of a panel card (high contrast: the `line` grey) |
| `accent` | `#5ec9b6` | `#0a6c60` | Focus, selection, active tab line, primary button |
| `ok` / `warn` / `danger` | `#62cb8c` / `#e3ad57` / `#f17a78` | `#17733f` / `#875700` / `#b42d33` | State only |

Dark neutrals are near-neutral greys with a faint cool cast (blue 2 to 4 steps above red), not blue-tinted slate. High contrast (`.dark.contrast`) uses the same greys, darker: `#08090b` / `#101113` / `#18191c` / `#212226` / `#2a2b2f`. There is no light high-contrast theme.

Every text token passes WCAG AA (4.5:1) on `canvas`, `surface` and `raised` in both themes. `apps/desktop/test/design-tokens.test.ts` enforces this.

### Type

- **UI:** Inter (bundled, `@fontsource-variable/inter`), so it renders the same on every OS. Use weights 400 and 500, and 600 only for dialog titles, the sidebar's section headers and the persona name in the assistant header.
- **Mono:** JetBrains Mono (bundled), for the terminal, commands, hosts and code. It is never used as decoration for labels.
- **Scale:** 11 / 12 / 13 / 14 px (`text-2xs` / `xs` / `sm` / `base`). The UI body is 13 px. Dialog titles are 14 px semibold. The assistant's empty-state titles ("Ask about core-sw1.") are 14 px regular. There is no larger size.
- Section labels are sentence case at 12 px medium in `fg-muted`. The sidebar's two section headers (Open connections, Sessions) are 13 px semibold in `fg` with a 16 px icon (`PanelHeader` with `icon`). Counts beside them and beside tree sections use one `CountBadge`. Do not use uppercase or tracked-out labels.

### Spacing, size, radius

- Spacing uses a 4 px grid. Rows are 28 px dense or 32 px in lists. Controls are 28 px (`md`) or 24 px (`sm`).
- The title bar is 36 px and the status bar 24 px. The terminal's inner padding is 8 px.
- Radius scale is 4 / 6 / 8 / 12 px (`rounded-sm` / `md` / `lg` / `xl`; `2xl` is also 12). Menu items, inputs and buttons use 6. Menus, popovers, tooltips, toasts and the select popup use 8. Dialogs and the palette use 12. Persona avatars are the exception: a rounded square at 22 % of their size (`rounded-[22%]`), the mascot tiles' own corner, at every size (see "Mascots").
- Floating layers get their edge from the shadow ring, never from a `border` on top of it:

| Token | Use | Dark | Light |
|---|---|---|---|
| `shadow-menu` | Menus, select, popovers, tooltips, hints | soft drop + `line-strong` ring + inset top highlight (white 5 %) | lighter drop + ring |
| `shadow-dialog` | Dialogs, palette | deeper drop + ring + inset top highlight | lighter drop + ring |
| `shadow-toast` | Toasts | drop + ring + inset top highlight | drop + ring |

- No backdrop blur on menus, the palette or their scrim. No coloured shadows or glows, except on AI presence surfaces (see "AI colour and glass (1.4)").
- Stacking: `--z-scrim` 40, `--z-dialog` 50, `--z-popover` 60 (menus, select, popovers and tooltips open above the dialog they came from).

### Motion

- Durations are tokens: `--dur-fast` 120, `--dur-base` 200, `--dur-slow` 320, `--dur-exit` 120. Overlays add `--dur-press` 100, `--dur-popover` 150 / `--dur-popover-exit` 100, `--dur-scrim` 150, `--dur-dialog` 200 / `--dur-dialog-exit` 120, `--dur-collapse` 200 / `--dur-collapse-exit` 160.
- Easings: entrances `--ease-out-quint` (`cubic-bezier(0.22, 1, 0.36, 1)`), exits `--ease-in`, layout `--ease-spring`.
- Popovers (menus, submenus, context menus, select, popovers, tooltips; `.hop-pop`): opacity 0 → 1, scale 0.97 → 1 and a 4 px slide from the side they open on, from the Radix transform origin. Exit: opacity → 0, scale → 0.98. Never from scale 0.
- Dialogs scale 0.97 → 1 with a fade; the scrim fades in 150 ms. The palette is a 120 ms fade plus scale 0.98 → 1 and exits with the same fade.
- Collapsibles (`.hop-collapsible`) animate height and opacity from `--radix-collapsible-content-height`.
- Press: buttons `scale(0.97)` for 100 ms; rows and menu items change colour only (`active:bg-active`). The highlighted row in every list is `bg-active`; `bg-hover` is pointer hover only. Menus have one sliding highlight bar (`menuSurface`).
- While the theme class changes, transitions are off for one frame (`.theme-swap`), so colours never stage.
- Only chrome animates: panels, menus, the palette, dialogs, tab rows, status marks and the 1.4 View Transitions ([PREMIUM-POLISH.md, "Motion (1.4)"](PREMIUM-POLISH.md#motion-14)). The terminal text never animates: View Transitions hide its old image and show the live new one unscaled. Hover colour changes may fade at 120 ms.
- `prefers-reduced-motion` turns every animation and transition off: `none`, not a very short duration, and the terminal cursor stops blinking (`styles.css`, `terminal/theme.ts`). `e2e/motion.spec.ts` checks that opening the palette, a dialog, a menu and a panel runs no transition or animation. The Approve arming delay is a timer, so it still holds; only its progress bar stops drawing.

## Do and don't

| Do | Don't |
|---|---|
| Mark the active tab with fg text and a 2 px accent line on top | Use filled pills or coloured tab backgrounds |
| Give each tab a 6 px status dot; show the close × only on hover or keyboard focus | Put icons and badges on every tab |
| Show a session's colour as a short dash under its tab (bottom edge), never on the active marker | Tint whole tabs by session colour |
| Show a risk label as a small outlined word in its colour (`Badge` / `RiskLabel`) | Use big badges, filled pills or stacked badges |
| Keep safety surfaces loud: the approval card's danger/warn frame, the typed hostname, the read-only and "Platform unknown" indicators | Quieten safety UX along with everything else |
| Show AI messages as a transcript: a "You" label or the persona's name, then text. A persona avatar appears only in the assistant header and the persona menu, dialog, templates gallery and settings list (amended for personas) | Use chat bubbles, avatars in the transcript, or sparkles |
| Show commands as monospace rows | Put each command in its own card |
| Use one line icon set (lucide), 1.5 stroke: 16 px in panel chrome (headers, title bar, composer controls), 14 px inline in rows and chips, 12 px in the 11 px status bar; only where it adds meaning | Use oversized icons, emoji, or illustrations in empty states (a suggestion chip's small icon is fine: it is an action) |
| Write empty states as one line of text plus the shortcut (`EmptyState` with `title`, `hint` and `shortcut`, an action id whose current key it shows) | Use hero empty states with illustrations or centred marketing copy, or a button where a key does the same |
| Give every hint on chrome the themed `Tooltip` (with its shortcut). A disabled control gets the tooltip on a wrapper so it still says why | Use a native `title` as a hint, or both at once. `title` is only the overflow reveal on truncated names, paths and commands |
| Give each icon one meaning (a paperclip attaches output to the message; `FileUp` brings in a capture file) | Reuse an icon for a different action |
| Use the type scale only: `text-2xs` / `xs` / `sm` / `base` | Use arbitrary sizes such as `text-[12px]` or `text-[11.5px]` |
| Use settings with a left nav and aligned label/control rows | Use top tabs over a long scrolling form |
| Use 1 px hairlines or a background step | Use gradients, glassmorphism, neon or double borders (AI presence surfaces excepted; see below) |
| Put lists inside a dialog directly on the dialog, with hairline or row-hover rows. Only editors, terminals and output wells get a frame | Use boxed lists or a card per item inside a dialog |
| Size titled tabs to their label (min 96 px, max the plan's width) | Stretch a short tab to the maximum width |
| Use the `scrim` token behind modals (faint in light, deeper in dark) | Use a fixed black scrim, which turns the light theme grey |

## Inset panels (1.8)

The owner asked for a more premium, finished window. The sidebar, the terminal area and the assistant are cards on the app base.

- **Geometry.** `--panel-gap` is 4 px: the space above the panels (under the title bar) and at the window's left and right. The resize handles are the gaps between panels: transparent, with a 2 px line in the middle on hover (after 200 ms), while dragging and on keyboard focus. A collapsed side panel takes its handle to zero width, so the window edge keeps one gap. There is no gap above the status bar: its 24 px already leave room. `--panel-radius` is 8 px.
- **Edge.** `.panel-card` clips its contents to the radius and draws `--c-panel-edge` as an inset ring on a pseudo-element above them, so it takes no pixels from the terminal grid. Split panes, the files and device splits, pane zoom and the focus frame live inside the terminal card unchanged.
- **Cost.** Measured with `e2e/refresh-capture.spec.ts`: 112 × 40 → 110 × 40 at 1440 × 900 and 85 × 30 → 83 × 30 at 1100 × 700.
- **Inside the panels.** The connection strip shows the protocol and session name as quiet pills (`bg-hover`, `bg-active`), the uptime, the wrap control and an info button that opens the session details. The assistant puts every row on one 12 px column (`AI_INSET`), shows the persona avatar at 28 px, the model and the mode as matching `headerPill`s, suggestions as `suggestionChip`s with a 14 px icon, and the composer as a 12 px-radius field with the send button inside (`features/ai/look.ts`). The status bar groups its items with a 12 px hairline (`.status-group`) and shows "N needs you" as an accent-soft pill.

## AI colour and glass (1.4)

The owner asked for Siri-like colour and Apple's liquid glass on the AI. This is the one exception to "one teal accent, no gradients or glows", and it has hard limits.

- **Only AI presence surfaces.** The Ask Netaira bar and answer card, its pane edge, the live orb in the status line, the inline AI chips (Explain · Fix, Ask · Explain), the assistant composer's focus ring and the "assistant at the wheel" rail. Nothing else: the terminal and its text, the sidebar, menus, the palette and dialogs stay solid and single-accent. The assistant panel stays calm, with only the composer's focus ring.
- **Colour means "AI is here" or "AI is working".** It never shows while AI is idle and absent: with no model connected, the bar that offers to connect one has no rim and the pane gets no edge. Brighter and moving means working. Faint and still means present.
- **Safety stays the loudest thing on screen.** The gradient never goes on Approve or Reject, the typed hostname, risk labels, Read-only or "Platform unknown — AI commands blocked", and never on any button. Text never sits on the gradient. The error chip keeps its danger dot.
- **Tokens** (`styles.css`): `--ai-1`…`--ai-4` are blue, violet, pink and amber, tuned per theme (light hues stay at or above 3:1 on white, for the focus ring). There are also `--ai-stops`, `--ai-gradient` (conic), `--ai-gradient-linear`, `--ai-glow` (the live orb's halo) and `--ai-glow-opacity` (the pane edge's blurred band). In high contrast and under `prefers-reduced-transparency`, all four hues become `--c-accent` and the glow is off.
- **Glass** (`.ai-glass`, `styles/ai-glass.css`) is a translucent fill (dark `rgb(28 28 32 / .62)`, light `rgb(250 250 252 / .62)`, chips `.78`) over `backdrop-filter: blur(24px) saturate(180%)`. It has a 1 px specular rim, brighter at the top with a faint shade at the bottom, and a soft drop. It goes solid (`--c-overlay` and the usual shadow) when `backdrop-filter` is unsupported, under `prefers-reduced-transparency`, in high contrast, and over a terminal theme of the opposite brightness to the app (`features/ai/glass.ts`), where the glass would turn grey under the text.
- **Rim** (`.ai-rim`) is a 1 px conic ring drawn by a masked pseudo-element. It is faint at rest and turns once every 4 s while `data-ai-busy` is set.
- **Motion.** Only opacity, `rotate` and the registered `--ai-angle` animate, never JS frames. Reduced motion stops every turn and breath, which leaves a still gradient.
- **No refraction.** An SVG `feTurbulence` + `feDisplacementMap` filter in `backdrop-filter: url(#…)` renders in Electron 45. At a 24 px blur the distortion cannot be seen, and at low blur it makes the terminal look broken, so it is not used.

## Mascots (persona avatars)

The built-in persona avatars are a family of illustrated animal mascots, one per job. They replaced flat SVG creatures that looked cheap. Each is a 256 px WebP tile: a pastel ground, a 22 % corner radius and transparent outside it, the animal front-on and centred with one prop that says what it does. The app draws every avatar (built-in or uploaded) as a rounded square with the same 22 % radius, never a circle, with `object-cover`. Uploaded pictures are centre-cropped to a full square PNG (96 px) and rounded only when drawn, so they sit with the mascots at 16 to 56 px.

| Persona | Mascot | Why |
|---|---|---|
| Aira | Red panda with a headset | The calm senior on the support line |
| Change reviewer | Tortoise with reading glasses | Slow, careful, reads every line |
| Teacher | Owl with spectacles | Explains the why |
| Terse | Calm black cat | Says little, misses nothing |
| BGP doctor | Fox with a stethoscope | Diagnoses sessions and paths |
| Link & interface medic | Rabbit with a patch cable | Lives at the port |
| Wireless RF helper | Bat with radio waves | Hears the air |
| VPN & IPsec fixer | Mole with a helmet and padlock | Works in the tunnels |
| Capture analyst | Raccoon with a magnifier | Goes through every packet |
| MOP writer | Beaver with a clipboard | Builds the plan step by step |
| Rollback planner | Armadillo with an undo arrow | Armoured, always has a way back |
| Hardening auditor | Hedgehog with a shield | Spikes out, defaults locked down |
| Firewall rule reviewer | Badger with a gatekeeper cap | Guards the gate, stubborn about rules |
| Network documenter | Elephant with a notebook | Never forgets |
| Shift handover | Meerkat with coffee | On watch, hands over the shift |
| Vendor translator | Parrot with speech bubbles | Speaks every CLI |

New mascots must match this set: the same soft illustrated style, line weight and front-on framing, a distinct pastel ground, one animal and one prop that says the job, 256 px WebP with transparent corners, under 24 KB. Original art only: no existing characters or brand mascots. Mascots appear only where persona avatars do (see "Do and don't"); never in the transcript, on safety surfaces or as decoration.

## Terminal themes

- **Netaira** (default, follows the app theme) is tuned for `#0d0e10` and `#fcfcfc` (the canvas did not change in 1.4). Every ANSI colour except black reaches at least 4.5:1 on its background. xterm's `minimumContrastRatio` covers dim text.
- **Graphite** is a softer, low-glare dark theme.
- The existing Midnight, Solarized Dark, Nord, Gruvbox Dark and Paper themes are kept. Their ids are stored in settings and must never be renamed.

## Window

- The window is frameless with tabs in the title bar.
  - **macOS:** native traffic lights (`titleBarStyle: 'hiddenInset'`), with the tab strip padded to clear them.
  - **Windows and Linux:** `frame: false` with Netaira's own minimise, maximise and close buttons at the right end of the title bar. Close calls `win.close()`, so the "Close N sessions?" confirmation still runs.
- Only empty title-bar space is a drag region. Tabs and buttons are `no-drag`.
