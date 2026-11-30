import { ContextMenu as CM, type DropdownMenu as DM } from 'radix-ui'
import { Check, ChevronRight } from 'lucide-react'
import { kbdLabel } from './Kbd'
import { cn } from './cn'

/**
 * One look for every menu: the menu bar, context menus (terminal, tab, session tree), dropdowns and
 * submenus. Dense like a desktop menu: 28 px rows, 13 px text, the shortcut right-aligned in plain
 * text, no icons except the checkmark and the submenu chevron. The check column (28 px) only takes
 * space when the menu has a checkbox, radio or MenuCheck row, or its content sets `data-inset`
 * (styles.css). The edge is the shadow ring (no border on top of it); the menu grows from its
 * Radix transform origin and fades out on close (`.hop-pop`). Disabled rows are `fg-subtle`, never
 * faded with opacity, so they keep 4.5:1 (test/a11y-contrast.test.ts).
 *
 * Spread `menuSurface` on every Content/SubContent for the sliding highlight.
 */
export const menuContent =
  'hop-pop z-[var(--z-popover)] min-w-56 max-h-[var(--radix-popper-available-height,calc(100vh-1rem))] overflow-y-auto max-w-[min(420px,90vw)] rounded-lg bg-overlay p-1 text-fg-muted shadow-menu outline-none'
export const menuItem =
  'hop-menu-row relative flex h-7 cursor-default select-none items-center gap-2 rounded-md pl-2.5 pr-2 text-sm outline-none data-[highlighted]:bg-active data-[highlighted]:text-fg active:bg-active data-[disabled]:pointer-events-none data-[disabled]:text-fg-subtle data-[state=open]:bg-active data-[state=open]:text-fg [&_svg]:size-3.5 [&_svg]:shrink-0'
export const menuDanger = 'text-danger data-[highlighted]:text-danger'
export const menuSeparator = '-mx-1 my-1 h-px bg-line'
export const menuLabel = 'hop-menu-label truncate pl-2.5 pr-2 pb-0.5 pt-1.5 text-xs text-fg-subtle'

/** Moves the one highlight bar to the highlighted row (Radix focuses rows on hover and arrows). */
function followHighlight(event: React.FocusEvent<HTMLElement>): void {
  const item = (event.target as HTMLElement).closest<HTMLElement>('[role^="menuitem"]')
  if (!item || item.closest('[role="menu"]') !== event.currentTarget) return
  const menu = event.currentTarget
  const prev = parseFloat(menu.style.getPropertyValue('--highlight-y'))
  menu.toggleAttribute('data-highlight-snap', !Number.isNaN(prev) && Math.abs(item.offsetTop - prev) > item.offsetHeight * 1.5)
  menu.style.setProperty('--highlight-y', item.offsetTop + 'px')
  event.currentTarget.style.setProperty('--highlight-height', item.offsetHeight + 'px')
}

/**
 * A menu fading out (exit animation, `data-state=closed`) never takes the keyboard back. Radix
 * focuses the menu when the pointer leaves a row, which happens when whatever the command opened
 * (the palette, a dialog, a context menu) appears under the pointer while the menu is still fading;
 * the focus would then return to the page when the menu unmounts. One listener covers every menu.
 */
if (typeof document !== 'undefined') {
  document.addEventListener(
    'focusin',
    (e) => {
      const closing = (e.target as Element | null)?.closest?.('[data-radix-menu-content][data-state=closed]')
      const back = e.relatedTarget as HTMLElement | null
      if (closing && back?.isConnected && !closing.contains(back)) back.focus({ preventScroll: true })
    },
    true
  )
}

/**
 * Props for any Radix menu Content or SubContent (DropdownMenu, ContextMenu, Menubar): the sliding
 * highlight. `<DM.Content {...menuSurface} className={menuContent}>`.
 */
export const menuSurface = { 'data-menu-surface': '', onFocusCapture: followHighlight } as const

/** The text of a menu entry. `&` marks the mnemonic, underlined while `mnemonics` is on. */
export function MenuText({ label, mnemonics = false, className }: { label: string; mnemonics?: boolean; className?: string }): React.JSX.Element {
  const parts: React.ReactNode[] = []
  let underlined = false
  for (let i = 0; i < label.length; i++) {
    const c = label[i]!
    if (c === '&' && label[i + 1] === '&') {
      parts.push('&')
      i++
    } else if (c === '&' && !underlined && i + 1 < label.length) {
      underlined = true
      const ch = label[++i]!
      parts.push(
        <span key={i} className={mnemonics ? 'underline underline-offset-2' : undefined}>
          {ch}
        </span>
      )
    } else parts.push(c)
  }
  return <span className={cn('min-w-0 flex-1 truncate', className)}>{parts}</span>
}

/** Right-aligned shortcut hint ("Ctrl+Shift+K", "⌘K"). */
export function MenuShortcut({ keys }: { keys?: string }): React.JSX.Element | null {
  if (!keys) return null
  // Hidden from the accessible name ("Copy", not "CopyCtrl+Shift+C"): the label is the name.
  return (
    <span aria-hidden className="ml-auto shrink-0 pl-6 text-xs tabular-nums text-fg-subtle">
      {kbdLabel(keys)}
    </span>
  )
}

/**
 * The check column: a checkmark when on (checkbox and radio items, or a plain item standing in for
 * one). Nothing when off: checkbox and radio rows reserve the column by their role, and a plain row
 * that shows a check reserves it through `data-menu-check` (styles.css), so plain menus stay tight.
 */
export function MenuCheck({ on }: { on: boolean }): React.JSX.Element | null {
  if (!on) return null
  return (
    <span aria-hidden data-menu-check="" className="absolute left-2 flex size-3.5 items-center justify-center">
      <Check className="size-3.5 text-fg" />
    </span>
  )
}

/** The submenu marker, right-aligned on a SubTrigger. */
export function MenuChevron(): React.JSX.Element {
  return <ChevronRight aria-hidden className="ml-auto size-3.5 shrink-0 text-fg-subtle" />
}

type CheckboxItemComponent = React.ForwardRefExoticComponent<DM.DropdownMenuCheckboxItemProps & React.RefAttributes<HTMLDivElement>>

/**
 * A ready checkbox row for any menu family: pass the family's CheckboxItem as `as`
 * (`DM.CheckboxItem`, `CM.CheckboxItem`, `MB.CheckboxItem`). `keepOpen` leaves the menu open
 * after a toggle (column pickers).
 */
export function MenuCheckboxItem({
  as: Item,
  checked,
  onCheckedChange,
  label,
  keys,
  disabled,
  keepOpen,
  className
}: {
  as: CheckboxItemComponent
  checked: boolean
  onCheckedChange: (on: boolean) => void
  label: React.ReactNode
  keys?: string
  disabled?: boolean
  keepOpen?: boolean
  className?: string
}): React.JSX.Element {
  return (
    <Item
      checked={checked}
      disabled={disabled}
      onSelect={keepOpen ? (e) => e.preventDefault() : undefined}
      onCheckedChange={(on) => onCheckedChange(on === true)}
      className={cn(menuItem, className)}
    >
      <MenuCheck on={checked} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <MenuShortcut keys={keys} />
    </Item>
  )
}

export function ContextItem({ label, keys, disabled, onSelect }: { label: string; keys?: string; disabled?: boolean; onSelect: () => void }): React.JSX.Element {
  return (
    <CM.Item className={menuItem} disabled={disabled} onSelect={onSelect}>
      <MenuText label={label} />
      <MenuShortcut keys={keys} />
    </CM.Item>
  )
}
