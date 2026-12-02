import { X } from 'lucide-react'
import { Roll } from '../../design/Roll'
import { useEffect, useRef } from 'react'
import { Button, Tooltip } from '../../design'
import { capTail, catchUpText } from '../../lib/catchup'
import { scrubTerminalText } from '../../lib/command-evidence'
import { dismiss, release, used } from '../../lib/hints'
import { terminals } from '../../lib/terminals'
import { useUi } from '../../store'
import { askAbout } from '../ai/store'
import { clearCatchUp, useLive, type CatchUp } from './store'

/** Under the IPC limit (200k), like a block's Ask: main redacts first, then trims for the model. */
const SUMMARY_MAX_CHARS = 190_000

/** The output since the engineer left: from the marker to the end of the normal buffer, wrapped rows joined. */
function newOutput(tabId: string, c: CatchUp): string {
  const term = terminals.get(tabId)?.term
  if (!term) return ''
  const buf = term.buffer.normal
  const start = c.marker && !c.marker.isDisposed && c.marker.line >= 0 ? c.marker.line : 0
  const lines: string[] = []
  for (let y = start; y < buf.length; y++) {
    const line = buf.getLine(y)
    if (!line) continue
    const text = line.translateToString(true)
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text
    else lines.push(text)
  }
  while (lines.length && !lines.at(-1)!.trim()) lines.pop()
  return lines.join('\n')
}

const hhmm = (at: number) => new Date(at).toTimeString().slice(0, 5)

/**
 * The catch-up row (docs/design/LIVENESS-AI.md §5): back on a tab after 2 minutes or more with new
 * output, one 28 px row over the top of the pane (an overlay: the terminal never refits for it).
 * Summarize asks the assistant; × or Esc dismisses (the hint governor cools the kind down); any
 * other key typed into the pane just hides it.
 */
export function CatchUpRow({ tabId }: { tabId: string }): React.JSX.Element | null {
  const c = useLive((s) => s[tabId]?.catchUp)
  const row = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!c) return
    const pane = row.current?.closest<HTMLElement>('[data-pane-id]')
    if (!pane) return
    // Capture: the terminal is portalled here as a DOM node, so its key events pass through the pane first.
    const key = (e: KeyboardEvent) => {
      if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) return
      // Enter, Space and Tab on the row's own buttons work the buttons.
      if (e.key !== 'Escape' && row.current?.contains(e.target as Node)) return
      if (e.key === 'Escape') {
        // Esc closes the row only: it does not also reach the device.
        e.preventDefault()
        e.stopPropagation()
        dismiss(tabId, 'catch-up')
      } else release(tabId, 'catch-up')
      clearCatchUp(tabId)
    }
    pane.addEventListener('keydown', key, true)
    return () => pane.removeEventListener('keydown', key, true)
  }, [c, tabId])

  if (!c) return null
  const text = catchUpText(c.since, c.diff)
  const summarize = () => {
    const out = capTail(scrubTerminalText(newOutput(tabId, c)), SUMMARY_MAX_CHARS)
    used(tabId, 'catch-up')
    clearCatchUp(tabId)
    useUi.getState().set({ aiOpen: true })
    askAbout({ tabId, text: out, intent: 'summarize', subject: 'the output since ' + hhmm(c.since) })
  }
  const close = () => {
    dismiss(tabId, 'catch-up')
    clearCatchUp(tabId)
    terminals.get(tabId)?.focus()
  }
  return (
    <div
      ref={row}
      data-catch-up=""
      role="region"
      aria-label="New output while you were away"
      className="catch-up-in absolute inset-x-0 top-7 z-10 flex h-7 items-center gap-2 border-b border-line bg-surface pl-3 pr-1 text-2xs text-fg-muted"
    >
      <span className="min-w-0 flex-1 truncate tabular-nums" title={text}><Roll value={text} className="max-w-full truncate align-bottom" /></span>
      <Button size="sm" variant="ghost" onClick={summarize}>Summarize</Button>
      <Tooltip label="Dismiss" shortcut="Escape">
        <Button size="icon-sm" variant="ghost" aria-label="Dismiss catch-up" onClick={close}>
          <X />
        </Button>
      </Tooltip>
    </div>
  )
}
