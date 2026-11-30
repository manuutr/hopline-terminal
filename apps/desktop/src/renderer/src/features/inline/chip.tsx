import type { Terminal } from '@xterm/xterm'
import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react'
import { cell } from '../blocks/BlockLayer'
import { cn, Tooltip } from '../../design'
import type { Grid } from './anchor'

/**
 * The terminal grid in the pane's coordinates (the element the overlays are positioned in), read
 * from the DOM the way BlockLayer positions its toolbar. Null before xterm has laid out.
 */
export function gridOf(term: Terminal): Grid | null {
  const c = cell(term)
  const screen = term.element?.querySelector<HTMLElement>('.xterm-screen')
  const pane = term.element?.parentElement?.offsetParent as HTMLElement | null | undefined
  if (!c || !screen || !pane) return null
  const s = screen.getBoundingClientRect()
  const p = pane.getBoundingClientRect()
  return { left: s.left - p.left, top: s.top - p.top, cellW: c.w, cellH: c.h, width: pane.clientWidth, height: pane.clientHeight, viewportY: term.buffer.active.viewportY, rows: term.rows }
}

/** Re-render at most once per frame on scrolls, resizes and renders, while `on`. */
export function useFollowGrid(term: Terminal, on: boolean): void {
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (!on) return
    let raf = 0
    const kick = () => {
      if (!raf) raf = requestAnimationFrame(() => ((raf = 0), redraw()))
    }
    const subs = [term.onScroll(kick), term.onResize(kick), term.onRender(kick)]
    return () => {
      cancelAnimationFrame(raf)
      subs.forEach((s) => s.dispose())
    }
  }, [term, on])
}

/** The chip's rendered size (measured after layout; a close estimate until then). */
export function useChipSize(initial: { w: number; h: number }): [React.RefObject<HTMLDivElement | null>, { w: number; h: number }] {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState(initial)
  useLayoutEffect(() => {
    const el = ref.current
    if (el && (el.offsetWidth !== size.w || el.offsetHeight !== size.h) && el.offsetWidth) setSize({ w: el.offsetWidth, h: el.offsetHeight })
  })
  return [ref, size]
}

/** Esc while the terminal has the keyboard: ours while a chip shows, and never sent to the device. */
export function useEscape(term: Terminal, on: boolean, onEscape: () => void): void {
  const handler = useRef(onEscape)
  handler.current = onEscape
  useEffect(() => {
    const el = term.element
    if (!on || !el) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.isComposing) return
      // Capture phase on xterm's root: the key never reaches its textarea, so no ESC goes out.
      e.preventDefault()
      e.stopPropagation()
      handler.current()
    }
    el.addEventListener('keydown', onKey, true)
    return () => el.removeEventListener('keydown', onKey, true)
  }, [term, on])
}

const chipBtn =
  'flex h-[18px] items-center rounded px-1.5 text-fg outline-none transition-colors duration-[var(--dur-fast)] ease-[var(--ease-std)] hover:bg-hover active:bg-active focus-visible:ring-1 focus-visible:ring-ring'

export function ChipButton({ label, tip, onClick, children }: { label: string; tip: string; onClick: () => void; children: ReactNode }): React.JSX.Element {
  return (
    <Tooltip label={tip} side="top">
      <button type="button" aria-label={label} className={chipBtn} onClick={onClick}>
        {children}
      </button>
    </Tooltip>
  )
}

export const ChipDot = (): React.JSX.Element => <span aria-hidden className="mx-0.5 text-fg-subtle">·</span>

/**
 * The chip surface: a quiet 22 px pill in the overlay surface over the grid. Pointer-down never
 * reaches xterm (no selection change) and never moves focus off the terminal.
 */
export function ChipSurface({
  surfaceRef,
  label,
  className,
  style,
  onEscape,
  children,
  ...rest
}: {
  surfaceRef: React.RefObject<HTMLDivElement | null>
  label: string
  className?: string
  style: React.CSSProperties
  onEscape: () => void
  children: ReactNode
} & Record<`data-${string}`, string | number | undefined>): React.JSX.Element {
  return (
    <div
      ref={surfaceRef}
      role="group"
      aria-label={label}
      {...rest}
      onMouseDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onEscape()
        }
      }}
      className={cn('inline-chip absolute flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-md bg-overlay px-1 text-xs text-fg-muted shadow-menu', className)}
      style={style}
    >
      {children}
    </div>
  )
}
