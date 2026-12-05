/**
 * The assistant panel's shared look (1.8 visual refresh). One horizontal inset for every row (header,
 * scope, trust bar, log, notices, composer), so the panel's columns line up, plus the classes the
 * device, workspace and capture conversations share.
 */

/** The one 12 px column every assistant row sits on. */
export const AI_INSET = 'px-3'

/** A header pill (model, read-only / changes allowed): the same height, radius and type. */
export const headerPill =
  'flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 text-2xs font-medium transition-colors duration-[var(--dur-fast)] hover:bg-hover active:bg-active'

/** The composer field: rounded, the send button inside it. */
export const composerField =
  'flex items-end gap-1.5 rounded-xl border border-line-input bg-raised p-1.5 transition-colors duration-[var(--dur-fast)] focus-within:border-accent'

/** A suggested question: a pill chip with a small icon. */
export const suggestionChip =
  'inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-left text-xs text-fg-muted transition-colors duration-[var(--dur-fast)] hover:border-line-strong hover:bg-hover hover:text-fg active:bg-active'

/** A ghost chip: a removable token (a composer mention), outlined with no fill until hovered. */
export const ghostChip =
  'inline-flex max-w-full items-center gap-1 rounded-md border border-line px-2 py-1 text-left text-xs text-fg-muted transition-colors duration-[var(--dur-fast)] hover:border-line-strong hover:bg-hover hover:text-fg active:bg-active'

/** An attach control under the composer: icon and label, icon only when the panel is narrow. */
export const attachButton =
  'flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-xs text-fg-muted transition-colors duration-[var(--dur-fast)] hover:bg-hover hover:text-fg active:bg-active disabled:pointer-events-none disabled:text-fg-subtle'
