import { toast } from '../../lib/notify'
import { useUi } from '../../store'
import { useDevice } from '../device/store'

/** Narrower than this, a terminal pane stops being readable (about 38 columns). */
export const MIN_PANE_PX = 300

/**
 * C11: on a laptop-width window, opening the device panel or Aira's panel beside a split squeezed
 * each terminal to about 110 px. When opening one leaves a visible terminal pane under
 * MIN_PANE_PX, the session sidebar steps aside (the panel you just asked for wins) and a toast
 * offers it back. If that is not enough (or the sidebar was already closed), the panel just opened
 * takes its minimum width. Only on an open: a window you resize yourself is left as you made it, and so is
 * a sidebar you reopen afterwards.
 */
/** Shrink a side panel to its minimum width; each panel registers its own (DeviceSplit, AppShell). */
export const shrinkToMin: { device?: () => void; ai?: () => void } = {}

export function installMakeRoom(measure: () => number | undefined): () => void {
  // Aira's panel opens inside a view transition, whose update can land a few frames later: look
  // after the next paint and again once the move has had time to settle.
  const later = (f: () => void) => {
    requestAnimationFrame(() => requestAnimationFrame(f))
    setTimeout(f, 300)
  }
  const narrow = () => {
    const width = measure()
    return width !== undefined && width < MIN_PANE_PX
  }
  let done = false
  const check = (opened: 'device' | 'ai') => {
    done = false
    later(() => {
      if (done || !narrow()) return
      done = true
      const ui = useUi.getState()
      if (ui.sidebarOpen) {
        ui.set({ sidebarOpen: false })
        toast('Sessions hidden to make room', {
          id: 'make-room',
          duration: 6000,
          action: { label: 'Show', onClick: () => useUi.getState().set({ sidebarOpen: true }) }
        })
        // Once the sidebar has gone (its own transition), the panel just opened gives way to its
        // minimum if the panes are still too narrow.
        setTimeout(() => { if (!useUi.getState().sidebarOpen && narrow()) shrinkToMin[opened]?.() }, 350)
      } else shrinkToMin[opened]?.()
    })
  }
  const offUi = useUi.subscribe((cur, prev) => { if (cur.aiOpen && !prev.aiOpen) check('ai') })
  const offDevice = useDevice.subscribe((cur, prev) => { if (cur.open && !prev.open) check('device') })
  return () => { offUi(); offDevice() }
}

/** The narrowest visible terminal pane in the terminal column (a split has two or more). */
export function narrowestPane(): number | undefined {
  const widths = [...document.querySelectorAll('[data-terminal-column] .xterm')]
    .map((el) => el.getBoundingClientRect().width)
    .filter((w) => w > 0)
  return widths.length ? Math.min(...widths) : undefined
}
