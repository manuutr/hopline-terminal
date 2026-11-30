import { useEffect, useRef, useState } from 'react'
import { askAbout, type ExplainIntent } from '../ai/store'
import { useUi } from '../../store'
import { useSummon } from '../summon/store'
import { scrubTerminalText } from '../../lib/command-evidence'
import type { Block } from '../../lib/blocks'
import { canShow, claim, dismiss, hintsEnabled, quietAt, release, subscribeHints, used } from '../../lib/hints'
import type { BlockController } from '../blocks/controller'
import { errorRow, scanBlockError } from '../blocks/useBlockError'
import { errorChipAt } from './anchor'
import { ChipButton, ChipDot, ChipSurface, gridOf, useChipSize, useEscape, useFollowGrid } from './chip'

/** The latest block of the terminal that is still in the buffer. */
const latest = (ctl: BlockController): Block | undefined => {
  for (let i = ctl.blocks.length - 1; i >= 0; i--) if (!ctl.blocks[i]!.start.isDisposed) return ctl.blocks[i]
  return undefined
}

/**
 * Feature 7 (docs/design/LIVENESS-AI.md): `Explain · Fix` at the first error line of the latest
 * block, always visible (the hover toolbar keeps its "Ask AI why"). Detection is the idle-time
 * scan of each block as it closes; nothing is sent until a click. Offered once per block, through
 * the hint governor. A sibling of BlockLayer: same grid maths, but not tied to hover.
 */
export function ErrorChip({ ctl }: { ctl: BlockController }): React.JSX.Element | null {
  const tabId = ctl.tabId
  const term = ctl.term
  const [blockId, setBlockId] = useState<number | null>(null)
  /** Whether the chip holds the tab's hint slot (it gives it up while scrolled out of view). */
  const [held, setHeld] = useState(false)
  const shown = useRef<number | null>(null)
  const lastKeyAt = useRef(0)
  const offered = useRef(new Set<number>())
  const [ref, size] = useChipSize({ w: 112, h: 22 })
  const agentBusy = useUi((s) => !!s.tabs.find((t) => t.tabId === tabId)?.agentBusy)

  const hide = (how: 'release' | 'dismiss' | 'used') => {
    if (shown.current === null) return
    shown.current = null
    if (how === 'dismiss') dismiss(tabId, 'error')
    else if (how === 'used') used(tabId, 'error')
    else release(tabId, 'error')
    setBlockId(null)
    setHeld(false)
  }
  const hideRef = useRef(hide)
  hideRef.current = hide

  // Each block, once, as it closes: scan at idle; offer the chip when it has an error and the governor agrees.
  useEffect(() => {
    let cancelScan = () => {}
    let retry: ReturnType<typeof setTimeout> | undefined
    const offer = (b: Block) => {
      if (latest(ctl) !== b || b.start.isDisposed) return
      // The assistant is driving this tab: its own steps report errors, and Esc is its take-over key.
      if (useUi.getState().tabs.find((t) => t.tabId === tabId)?.agentBusy) return
      const now = Date.now()
      if (canShow(tabId, 'error', lastKeyAt.current, now)) {
        if (!claim(tabId, 'error')) return
        shown.current = b.id
        setBlockId(b.id)
        setHeld(true)
        return
      }
      // Held back only by the keystrokes that ran the command: look again once typing is quiet,
      // unless the user typed at the new prompt since the block closed (they moved on).
      const at = quietAt(lastKeyAt.current)
      if (at > now && lastKeyAt.current <= b.closedAt) retry = setTimeout(() => lastKeyAt.current <= b.closedAt && offer(b), at - now + 20)
    }
    const consider = () => {
      const b = latest(ctl)
      if (!b || offered.current.has(b.id)) return
      offered.current.add(b.id)
      // A newer block supersedes the chip (the next keystroke has normally dismissed it already).
      if (shown.current !== null && shown.current !== b.id) hideRef.current('release')
      cancelScan()
      clearTimeout(retry)
      cancelScan = scanBlockError(ctl, b, (found) => found && offer(b))
    }
    const off = ctl.onChange(consider)
    return () => {
      off()
      cancelScan()
      clearTimeout(retry)
    }
  }, [ctl, tabId])
  // The next keystroke at the prompt hides it; Esc (caught before it reaches the device) dismisses it.
  useEffect(() => {
    const d = term.onData(() => {
      lastKeyAt.current = Date.now()
      // Typing past the chip hides it without counting against it: only Esc is a dismissal (LIVENESS-AI.md).
      hideRef.current('release')
    })
    return () => d.dispose()
  }, [term])

  // Inline hints switched off in Settings: go at once. Unmount: give the slot back.
  useEffect(() => subscribeHints(() => !hintsEnabled() && hideRef.current('release')), [])
  useEffect(() => () => hideRef.current('release'), [])

  useFollowGrid(term, blockId !== null)

  const block = ctl.byId(blockId)
  const row = block ? errorRow(block) : undefined
  const g = row !== undefined ? gridOf(term) : null
  const endCol = row !== undefined ? (term.buffer.active.getLine(row)?.translateToString(true).length ?? 0) : 0
  const at = g && row !== undefined ? errorChipAt(g, row, endCol, size.w, size.h) : null
  const visible = !!at

  // The block left the buffer (cleared, or trimmed from the scrollback): the chip goes with it.
  useEffect(() => {
    if (blockId !== null && !block) hideRef.current('release')
  }, [blockId, block])
  // Out of view: give the slot back so another hint may use it; back in view: take it again if free.
  useEffect(() => {
    if (blockId === null) return
    if (visible) setHeld(claim(tabId, 'error'))
    else {
      release(tabId, 'error')
      setHeld(false)
    }
  }, [visible, blockId, tabId])

  useEscape(term, visible && held && !agentBusy, () => hide('dismiss'))

  // Ask Hopline is open over this pane: its chips already carry the error and the selection.
  const summoned = useSummon((st) => st.open && st.tabId === tabId)
  if (!block || !at || !held || summoned) return null
  const ask = (intent: ExplainIntent) => {
    const text = ctl.askText(block)
    const subject = scrubTerminalText(block.command)
    hide('used')
    askAbout({ tabId, text, intent, subject })
  }
  return (
    <ChipSurface
      term={term}
      surfaceRef={ref}
      label={`Error in ${block.command}`}
      data-testid="error-chip"
      data-block-id={block.id}
      className="z-[6] animate-fade-in"
      style={{ top: at.top, left: at.left }}
      onEscape={() => {
        hide('dismiss')
        term.focus()
      }}
    >
      <span aria-hidden className="inline-chip-mark ml-0.5 mr-0.5 size-1.5 rounded-full bg-danger" />
      <ChipButton label="Explain error" tip="Ask the assistant why the device rejected this" onClick={() => ask('why-error')}>
        Explain
      </ChipButton>
      <ChipDot />
      <ChipButton label="Fix error" tip="Ask for a corrected command; it arrives as a proposal to approve" onClick={() => ask('fix')}>
        Fix
      </ChipButton>
    </ChipSurface>
  )
}
