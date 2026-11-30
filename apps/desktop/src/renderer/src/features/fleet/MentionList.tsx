import { Folder as FolderIcon, Server, Tag } from 'lucide-react'
import type { MentionSuggestion } from '@shared/mentions'
export { mentionComplete, mentionKey } from '@shared/mentions'

import { cn } from '../../design'

/**
 * The @-mention suggestion list (F11), used by the panel composer and the terminal's "@ai" line.
 * Keyboard-first: the owner of the text field handles ↑↓, Tab/Enter and Esc and passes `index`;
 * a click picks too. Menu rows (overlay surface, 28 px rows, name + host); the highlighted row is
 * `bg-active` like every list. It grows from the side it opens on: above the field unless `style`
 * places it below (`top`).
 */
export function MentionList({ id, items, index, onPick, className, style }: { id: string; items: MentionSuggestion[]; index: number; onPick: (i: number) => void; className?: string; style?: React.CSSProperties }): React.JSX.Element {
  const side = style?.top !== undefined ? 'bottom' : 'top'
  return (
    <div
      id={id}
      role="listbox"
      aria-label="Devices"
      data-testid="mention-list"
      data-side={side}
      style={{ '--radix-popper-transform-origin': side === 'top' ? 'bottom left' : 'top left', ...style } as React.CSSProperties}
      className={cn('hop-pop z-20 min-w-56 max-w-80 rounded-lg bg-overlay p-1 text-sm shadow-menu', className)}
      onMouseDown={(e) => e.preventDefault() /* keep the focus in the field */}
    >
      {items.length === 0 ? (
        <div className="flex h-7 items-center pl-2.5 pr-2 text-fg-subtle">No saved session matches</div>
      ) : (
        items.map((s, i) => (
          <div
            key={`${s.kind}:${s.name}`}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === index}
            data-name={s.name}
            onClick={() => onPick(i)}
            className={cn('flex h-7 cursor-default items-center gap-2 rounded-md pl-2.5 pr-2 active:bg-active [&_svg]:size-3.5 [&_svg]:shrink-0', i === index ? 'bg-active text-fg' : 'text-fg-muted hover:bg-hover')}
          >
            <span aria-hidden className="text-fg-subtle">
              {s.kind === 'tag' ? <Tag /> : s.kind === 'folder' ? <FolderIcon /> : <Server />}
            </span>
            <span className="min-w-0 truncate text-fg">{s.kind === 'tag' ? `#${s.name}` : s.name}</span>
            <span className="ml-auto shrink-0 pl-6 font-mono text-xs text-fg-subtle">{s.detail}</span>
          </div>
        ))
      )}
      <div aria-hidden className="-mx-1 mt-1 flex h-6 items-center gap-2 border-t border-line px-3.5 pt-px text-2xs text-fg-subtle">
        <span>↑↓ choose</span>
        <span>Tab or Enter insert</span>
        <span>Esc close</span>
      </div>
    </div>
  )
}

