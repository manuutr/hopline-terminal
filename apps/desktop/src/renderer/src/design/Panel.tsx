import type { ReactNode } from 'react'
import { cn } from './cn'

/**
 * The 36px header strip used by every collapsible panel. With an `icon` it is a section header (the
 * sidebar's Open connections and Sessions): a 16 px icon, the title one step up in `fg`, and the
 * count or actions right-aligned. The icon gives way first when the panel is narrow.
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
      {icon && <span aria-hidden className="mr-1 hidden shrink-0 text-fg-muted @min-[200px]/header:flex">{icon}</span>}
      <div data-panel-title className={cn('min-w-0 flex-1 truncate', icon ? 'text-sm font-semibold text-fg' : 'text-xs font-medium text-fg-muted', titleClassName)}>{title}</div>
      {children}
    </div>
  )
}

/** A count beside a section title: a small, quiet, tabular badge (the same in every section). */
export function CountBadge({ n, className, decorative = true }: { n: number; className?: string; /** false: part of the row's accessible name (tree sections). */ decorative?: boolean }): React.JSX.Element {
  return <span aria-hidden={decorative || undefined} className={cn('flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md bg-hover px-1.5 text-2xs tabular-nums text-fg-muted', className)}>{n}</span>
}

export function Separator({ className, vertical }: { className?: string; vertical?: boolean }): React.JSX.Element {
  return <div className={cn(vertical ? 'w-px self-stretch' : 'h-px w-full', 'bg-line', className)} />
}
