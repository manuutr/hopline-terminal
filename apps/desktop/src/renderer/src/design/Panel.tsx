import type { ReactNode } from 'react'
import { cn } from './cn'

/**
 * The 36px header strip used by every collapsible panel. With an `icon` it is a source-list section
 * header (the sidebar's Open connections and Sessions), drawn the way macOS draws one: a quiet
 * 11 px semibold title in the secondary colour, so the rows under it lead. The icon stays out of
 * the strip (it still names the section in narrow layouts and menus); the count or actions sit
 * right-aligned.
 */
export function PanelHeader({
  title,
  icon,
  children,
  className,
  titleClassName
}: {
  title: ReactNode
  icon?: ReactNode
  children?: ReactNode
  className?: string
  /** `flex-none`: the title keeps its width and the controls give way instead. */
  titleClassName?: string
}): React.JSX.Element {
  return (
    <div className={cn('@container/header flex h-9 shrink-0 items-center gap-1 border-b border-line px-3', className)}>
      <div data-panel-title className={cn('min-w-0 flex-1 truncate', icon ? 'text-2xs font-semibold tracking-[0.01em] text-fg-subtle' : 'text-xs font-medium text-fg-muted', titleClassName)}>{title}</div>
      {children}
    </div>
  )
}

/** A count beside a section title: plain secondary figures, as a macOS source list shows them. */
export function CountBadge({ n, className, decorative = true }: { n: number; className?: string; /** false: part of the row's accessible name (tree sections). */ decorative?: boolean }): React.JSX.Element {
  return <span aria-hidden={decorative || undefined} className={cn('flex h-5 min-w-5 shrink-0 items-center justify-end px-0.5 text-2xs tabular-nums text-fg-subtle', className)}>{n}</span>
}

export function Separator({ className, vertical }: { className?: string; vertical?: boolean }): React.JSX.Element {
  return <div className={cn(vertical ? 'w-px self-stretch' : 'h-px w-full', 'bg-line', className)} />
}
