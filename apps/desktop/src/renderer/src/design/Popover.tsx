import { Popover as P } from 'radix-ui'
import { forwardRef, type ComponentPropsWithoutRef, type ElementRef } from 'react'
import { cn } from './cn'
import { useToastObstacle } from '../lib/toast-avoid'

/** The floating surface shared by menus and popovers: overlay, 8 px radius, the shadow ring as its edge. */
export const popoverContent = 'hop-pop z-[var(--z-popover)] rounded-lg bg-overlay p-3 text-sm text-fg shadow-e3 outline-none'

export const Popover = P.Root
export const PopoverTrigger = P.Trigger
export const PopoverAnchor = P.Anchor
export const PopoverClose = P.Close

/**
 * Popover content in the menu surface and motion (grows from the trigger side, fades out on close).
 * Portalled; `sideOffset` defaults to 4. `<Popover><PopoverTrigger asChild>…</PopoverTrigger><PopoverContent>…</PopoverContent></Popover>`
 */
export const PopoverContent = forwardRef<ElementRef<typeof P.Content>, ComponentPropsWithoutRef<typeof P.Content>>(function PopoverContent(
  { className, sideOffset = 4, collisionPadding = 8, ...props },
  ref
) {
  // Toasts move aside while it is open, so they never cover its actions (lib/toast-avoid).
  const surface = useToastObstacle(ref)
  return (
    <P.Portal>
      <P.Content ref={surface}sideOffset={sideOffset} collisionPadding={collisionPadding} className={cn(popoverContent, className)} {...props} />
    </P.Portal>
  )
})
