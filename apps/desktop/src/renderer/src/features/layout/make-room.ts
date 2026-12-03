import { toast } from '../../lib/notify'
import { useUi } from '../../store'
import { useDevice } from '../device/store'

/** Narrower than this, a terminal pane stops being readable (about 38 columns). */
export const MIN_PANE_PX = 300

/**
 * C11: on a laptop-width window, opening the device panel or Aira's panel beside a split squeezed
 * each terminal to about 110 px. When opening one leaves a visible terminal pane under
 * MIN_PANE_PX, the session sidebar steps aside (the panel you just asked for wins) and a toast
 * offers it back. Only on an open: a window you resize yourself is left as you made it, and so is
 * a sidebar you reopen afterwards.
 */
export function installMakeRoom(measure: () => number | undefined): () => void {
  // Aira's panel opens inside a view transition, whose update can land a few frames later: look
  // after the next paint and again once the move has had time to settle.
  const check = () => {
    requestAnimationFrame(() => requestAnimationFrame(makeRoom))
    setTimeout(makeRoom, 300)
  }
  const makeRoom = () => {
    const ui = useUi.getState()
    const width = measure()
    if (!ui.sidebarOpen || width === undefined || width >= MIN_PANE_PX) return
    ui.set({ sidebarOpen: false })
    toast('Sessions hidden to make room', {
      id: 'make-room',
      duration: 6000,
      action: { label: 'Show', onClick: () => useUi.getState().set({ sidebarOpen: true }) }
    })
  }
  const offUi = useUi.subscribe((cur, prev) => { if (cur.aiOpen && !prev.aiOpen) check() })
  const offDevice = useDevice.subscribe((cur, prev) => { if (cur.open && !prev.open) check() })
  return () => { offUi(); offDevice() }
}

/** The narrowest visible terminal pane in the terminal column (a split has two or more). */
export function narrowestPane(): number | undefined {
  const widths = [...document.querySelectorAll('[data-terminal-column] .xterm')]
    .map((el) => el.getBoundingClientRect().width)
    .filter((w) => w > 0)
  return widths.length ? Math.min(...widths) : undefined
}
