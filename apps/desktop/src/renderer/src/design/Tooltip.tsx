import { Tooltip as T } from 'radix-ui'
import type { ReactNode } from 'react'
import { Kbd } from './Kbd'

export const TooltipProvider = ({ children }: { children: ReactNode }): React.JSX.Element => (
  <T.Provider delayDuration={500} skipDelayDuration={300}>
    {children}
  </T.Provider>
)

export function Tooltip({
  label,
  shortcut,
  side = 'bottom',
  disabled = false,
  children
}: {
  label: string
  shortcut?: string
  side?: 'top' | 'bottom' | 'left' | 'right'
  /** Keep the trigger but show nothing (a hint that only applies sometimes, without remounting the trigger). */
  disabled?: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <T.Root open={disabled ? false : undefined}>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content
          side={side}
          // .hop-pop: the popover motion (side-aware slide from the trigger, exit fade); the gap is
          // padding so the pointer can cross it.
          className="hop-pop z-[var(--z-popover)] data-[side=bottom]:pt-1.5 data-[side=top]:pb-1.5 data-[side=left]:pr-1.5 data-[side=right]:pl-1.5"
        >
          {/* Keep the visual gap inside the hit area, including after Popper flips sides. */}
          <div className="flex items-center gap-2 rounded-md bg-overlay px-2 py-1 text-xs text-fg shadow-menu">
            {label}
            {shortcut && <Kbd keys={shortcut} />}
          </div>
        </T.Content>
      </T.Portal>
    </T.Root>
  )
}
