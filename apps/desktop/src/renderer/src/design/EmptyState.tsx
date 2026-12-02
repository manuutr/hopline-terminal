import type { ReactNode } from 'react'
import { useShortcut } from '../lib/actions'
import { cn } from './cn'
import { Kbd } from './Kbd'

/**
 * An empty list or panel: one line of text and the shortcut for what to do next
 * (VISUAL-DIRECTION.md: "one line of text plus the shortcut", no icons in empty states).
 *
 * - `title`: what is empty, as a sentence ("No layouts yet.").
 * - `hint`: what to do about it, read with the shortcut after it ("Add a device").
 * - `shortcut`: an action id. Its current key is looked up in the keymap, so a rebinding shows
 *   here too; an action without a key shows no key cap.
 * - `action`: only when a button is the one way to go on (a retry, Compare with live).
 *
 * `icon` and `body` are the 1.7 props: `icon` is ignored and `body` reads as `hint`.
 */
export function EmptyState({
  title,
  hint,
  shortcut,
  action,
  className,
  body
}: {
  title: string
  hint?: ReactNode
  shortcut?: string
  action?: ReactNode
  className?: string
  /** @deprecated Use `hint`. */
  body?: ReactNode
  /** @deprecated Empty states have no icon; ignored. */
  icon?: ReactNode
}): React.JSX.Element {
  const keys = useShortcut(shortcut ?? '')
  const rest = hint ?? body
  return (
    <div data-empty-state="" className={cn('flex flex-col items-start gap-2 px-4 py-4 text-left animate-fade-in', className)}>
      <p className="max-w-md text-sm leading-relaxed text-fg-muted">
        <span className="text-fg">{title}</span>
        {rest && <> {rest}</>}
        {shortcut && keys && (
          <>
            {' '}
            <Kbd keys={keys} className="align-[1px]" />
          </>
        )}
      </p>
      {action}
    </div>
  )
}
