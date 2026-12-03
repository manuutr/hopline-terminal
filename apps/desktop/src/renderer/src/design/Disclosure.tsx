import { ChevronRight } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from './cn'
import { springTiming } from './motion'
import { reducedMotion } from './theme'

/**
 * The one disclosure (replaces native <details> triangles): a full-width header row with a chevron
 * that turns 90° in 150 ms, and a body that grows from its current height on the smooth spring and
 * folds away in 160 ms. Opening again mid-fold re-targets from the height on screen. Reduced motion:
 * the body appears and goes at once with a 120 ms fade; the chevron just turns.
 *
 *   <Disclosure summary="Advanced">…fields…</Disclosure>
 *   <Disclosure summary={<>Layer 3 <Badge>IPv4</Badge></>} open={open} onOpenChange={setOpen}>…</Disclosure>
 *
 * The body stays mounted while closed (hidden), so form fields inside keep their values.
 */
export function Disclosure({
  summary,
  children,
  open: controlled,
  defaultOpen = false,
  onOpenChange,
  className,
  summaryClassName,
  bodyClassName,
  actions
}: {
  summary: ReactNode
  children: ReactNode
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  summaryClassName?: string
  bodyClassName?: string
  /** Controls at the right of the header row (outside the toggle button). */
  actions?: ReactNode
}): React.JSX.Element {
  const [own, setOwn] = useState(defaultOpen)
  const open = controlled ?? own
  const [hidden, setHidden] = useState(!open)
  const body = useRef<HTMLDivElement>(null)
  const first = useRef(true)
  const id = useId()
  const toggle = () => {
    const next = !open
    if (controlled === undefined) setOwn(next)
    onOpenChange?.(next)
  }
  if (open && hidden) setHidden(false)

  useLayoutEffect(() => {
    const el = body.current
    if (first.current) {
      first.current = false
      return
    }
    if (!el) return
    const running = el.getAnimations().find((a) => a.id === 'hop-disclosure')
    // Where it is on screen now (mid-fold included), read before the running fold is cancelled.
    const from = el.getBoundingClientRect().height
    const opacity = getComputedStyle(el).opacity
    running?.cancel()
    if (reducedMotion()) {
      if (open) el.animate({ opacity: [0, 1] }, { duration: 120, easing: 'linear' })
      else setHidden(true)
      return
    }
    if (open) {
      const to = el.scrollHeight
      el.animate(
        { height: [`${running ? from : 0}px`, `${to}px`], opacity: [running ? opacity : '0', '1'], overflow: ['clip', 'clip'] },
        { ...springTiming('smooth'), id: 'hop-disclosure' }
      )
    } else {
      const a = el.animate(
        { height: [`${from}px`, '0px'], opacity: [opacity, '0'], overflow: ['clip', 'clip'] },
        { duration: 160, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards', id: 'hop-disclosure' }
      )
      void a.finished.then(() => {
        setHidden(true)
        a.cancel()
      }, () => {})
    }
  }, [open])

  return (
    <div className={className}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          id={`${id}-summary`}
          aria-controls={id}
          onClick={toggle}
          className={cn(
            'hop-ring-inset flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left text-sm text-fg-muted transition-colors duration-[var(--dur-fast)] hover:bg-hover hover:text-fg active:bg-active',
            summaryClassName
          )}
        >
          <ChevronRight aria-hidden className={cn('size-3.5 shrink-0 transition-transform duration-[var(--dur-chevron)] ease-[var(--ease-out)]', open && 'rotate-90')} />
          <span className="min-w-0 flex-1 truncate">{summary}</span>
        </button>
        {actions}
      </div>
      <div ref={body} id={id} hidden={hidden} className={bodyClassName}>
        {children}
      </div>
    </div>
  )
}
