import { cva, type VariantProps } from 'class-variance-authority'
import { forwardRef, useId, type ButtonHTMLAttributes } from 'react'
import { cn } from './cn'
import { Tooltip } from './Tooltip'

/*
 * Press (VISUAL-DIRECTION.md, "Hover and press"): `.hop-press` (styles.css) eases colour in 120 ms,
 * scales to .97 on press in 100 ms and springs back on the snappy spring. Destructive variants never
 * scale (`hop-press-flat`): they only darken.
 *
 * Disabled keeps a faint form of its variant, so a disabled primary still reads as the primary
 * action and never as an enabled secondary button. The label is fg-muted on the accent and danger
 * tints (accent/20: 4.6-5.7:1, danger/25: 4.5-5.1:1; disabled controls are exempt from AA, but these
 * stay legible) and fg-subtle elsewhere.
 */
const button = cva(
  'hop-press inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium disabled:pointer-events-none disabled:filter-none disabled:[&_kbd]:text-fg-subtle [&_svg]:size-3.5 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        // Pressed: a darker fill and scale(0.97) for 100 ms, so a click is felt (PREMIUM-POLISH.md).
        primary: 'bg-accent text-accent-fg hover:brightness-110 active:brightness-95 [&_kbd]:bg-black/15 [&_kbd]:text-current disabled:bg-accent/20 disabled:text-fg-muted',
        secondary: 'bg-raised text-fg border border-line-strong hover:bg-active active:bg-active/80 disabled:border-transparent disabled:bg-hover disabled:text-fg-subtle',
        ghost: 'text-fg-muted hover:text-fg hover:bg-hover active:bg-active disabled:bg-transparent disabled:text-fg-subtle',
        danger: 'hop-press-flat bg-danger-soft text-danger border border-danger/25 hover:bg-danger/12 active:bg-danger/14 focus-visible:outline-danger/50 disabled:border-transparent disabled:bg-danger-soft disabled:text-fg-subtle',
        // The one solid red: confirming a disruptive change, after the typed hostname matched.
        'danger-solid': 'hop-press-flat bg-danger text-white hover:brightness-110 active:brightness-95 focus-visible:outline-danger/60 dark:text-canvas [&_kbd]:bg-black/15 [&_kbd]:text-current disabled:bg-danger/25 disabled:text-fg-muted',
        ok: 'bg-ok-soft text-ok border border-ok/25 hover:bg-ok/11 active:bg-ok/12 disabled:border-transparent disabled:bg-ok-soft disabled:text-fg-subtle'
      },
      size: {
        sm: 'h-6 px-2 text-xs',
        md: 'h-7 px-2.5 text-sm',
        lg: 'h-8 px-3 text-sm',
        // A 28 px chrome square (title bar, toolbars): the 16 px chrome icon. Smaller buttons keep 14 px.
        icon: 'hop-press-icon size-7 [&_svg]:size-4!',
        'icon-sm': 'hop-press-icon size-6'
      }
    },
    defaultVariants: { variant: 'secondary', size: 'md' }
  }
)

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof button> & {
    /**
     * Why the button is disabled, in a few words that say what to do ("Type core-sw1 to run",
     * "Enter a host"). Shown as the tooltip while disabled and read by screen readers through
     * aria-describedby. Passing it (even while enabled) wraps the button in an inline-flex span that
     * takes the hover, so the DOM never changes shape when the button enables.
     */
    disabledReason?: string
    /** Classes for that wrapper (a `flex-1` or `w-full` button: put the sizing here too). */
    wrapperClassName?: string
  }

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, type = 'button', disabledReason, wrapperClassName, ...props },
  ref
) {
  const reasonId = useId()
  const el = (
    <button
      ref={ref}
      type={type}
      className={cn(button({ variant, size }), className)}
      {...props}
      aria-describedby={cn(props['aria-describedby'], props.disabled && disabledReason ? reasonId : undefined) || undefined}
    />
  )
  if (disabledReason === undefined) return el
  return (
    <Tooltip label={disabledReason} disabled={!props.disabled || !disabledReason}>
      <span data-disabled-reason={props.disabled ? '' : undefined} className={cn('inline-flex', wrapperClassName)}>
        {el}
        <span id={reasonId} hidden>
          {disabledReason}
        </span>
      </span>
    </Tooltip>
  )
})
