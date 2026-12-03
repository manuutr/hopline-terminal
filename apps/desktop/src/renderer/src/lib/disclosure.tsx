import { ChevronRight } from 'lucide-react'
import { Collapsible } from 'radix-ui'
import { cn } from '../design'

/**
 * A chevron disclosure whose content grows and shrinks in height (`.hop-collapsible`, the collapse
 * tokens). Replaces the native `<details>` triangle. Controlled or uncontrolled.
 * TODO(batch1): move to design/Disclosure once Batch 1 lands it, and switch callers over.
 */
export function Disclosure({
  summary,
  children,
  open,
  defaultOpen,
  onOpenChange,
  className,
  summaryClassName,
  contentClassName
}: {
  summary: React.ReactNode
  children: React.ReactNode
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  summaryClassName?: string
  contentClassName?: string
}): React.JSX.Element {
  return (
    <Collapsible.Root open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange} className={className}>
      <Collapsible.Trigger
        className={cn(
          'group/disclosure flex w-fit items-center gap-1 rounded-md py-1 text-left transition-colors duration-[var(--dur-fast)] hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--c-ring)]',
          summaryClassName
        )}
      >
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-fg-subtle transition-transform duration-[var(--dur-chevron)] ease-[var(--ease-out-quint)] group-data-[state=open]/disclosure:rotate-90" />
        {summary}
      </Collapsible.Trigger>
      <Collapsible.Content className={cn('hop-collapsible', contentClassName)}>{children}</Collapsible.Content>
    </Collapsible.Root>
  )
}
