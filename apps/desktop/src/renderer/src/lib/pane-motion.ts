import { durationToken, viewTransition } from '../design/view-transition'
import { activeWorkspace, useUi, type Workspace } from '../store'
import { findPane, panes } from './layout'

/** Pane moves as View Transitions (styles/motion.css, `hop-pane`). The terminal stays live. */
const paneEl = (id: string) => document.querySelector<HTMLElement>(`[data-pane-id="${CSS.escape(id)}"]`)
const naming = (name: string) => {
  let named: HTMLElement | null = null
  return {
    set(el: HTMLElement | null) {
      if (named) named.style.viewTransitionName = ''
      named = el
      if (el) el.style.viewTransitionName = name
    },
    clear() { this.set(null) }
  }
}

/**
 * Mod+Enter: a clip reveal, never a slide. Zooming in, the full-size live pane is revealed from the
 * pane's old box outwards; zooming out, the old full image is clipped down onto the pane's new box.
 * Terminal text stays where it is drawn; only the clip edge moves (200 ms ease-out-quint).
 */
export function zoomPane(): void {
  const ws = activeWorkspace(useUi.getState())
  if (!ws || panes(ws.root).length < 2) return useUi.getState().toggleZoom()
  const id = ws.zoomedPaneId ?? ws.focusedPaneId
  const zoomIn = !ws.zoomedPaneId
  const root = document.documentElement
  const name = naming('hop-pane')
  let from: DOMRect | undefined, to: DOMRect | undefined
  viewTransition('pane', () => useUi.getState().toggleZoom(), {
    before: () => {
      root.dataset.vtZoom = zoomIn ? 'in' : 'out'
      const el = paneEl(id)
      from = el?.getBoundingClientRect()
      name.set(el)
    },
    after: () => {
      const el = paneEl(id)
      to = el?.getBoundingClientRect()
      name.set(el)
    },
    ready: () => {
      if (!from || !to) return
      const outer = zoomIn ? to : from, inner = zoomIn ? from : to
      const inset = `inset(${inner.top - outer.top}px ${outer.right - inner.right}px ${outer.bottom - inner.bottom}px ${inner.left - outer.left}px)`
      const timing = { duration: durationToken('--dur-base'), easing: getComputedStyle(root).getPropertyValue('--ease-out-quint').trim() || 'ease-out' }
      if (zoomIn) {
        root.animate({ clipPath: [inset, 'inset(0)'] }, { ...timing, pseudoElement: '::view-transition-new(hop-pane)' })
      } else {
        // Hold the group on the old (full) box while its image is clipped down to the new one.
        const box = { transform: `translate(${from.left}px, ${from.top}px)`, width: from.width + 'px', height: from.height + 'px' }
        root.animate([box, box], { ...timing, pseudoElement: '::view-transition-group(hop-pane)' })
        root.animate({ clipPath: ['inset(0)', inset] }, { ...timing, pseudoElement: '::view-transition-old(hop-pane)' })
      }
    },
    done: () => {
      name.clear()
      delete root.dataset.vtZoom
    }
  })
}

/** Close a pane: it fades out over 120 ms above the panes that take its space. */
export function closePaneAnimated(paneId: string): void {
  const exists = useUi.getState().workspaces.some((w) => findPane(w.root, paneId))
  if (!exists) return
  const name = naming('hop-pane')
  viewTransition('pane', () => useUi.getState().closePane(paneId), {
    before: () => name.set(paneEl(paneId)),
    after: () => name.clear(),
    done: () => name.clear()
  })
}

// Panes each workspace has shown. A pane id a known workspace has never shown was just created.
const seen = new Map<string, Set<string>>()

/**
 * A new pane is revealed with a clip-path wipe from its divider, 200 ms. The terminal inside is
 * already at its final size: only the clip moves. Tab switches, unzoom and restored layouts remount
 * panes the workspace already knows, so they do not wipe.
 */
export function revealNewPane(ws: Workspace, paneId: string, el: HTMLElement | null, reduced: boolean): void {
  const known = seen.get(ws.id)
  if (!known) return void seen.set(ws.id, new Set([paneId, ...panes(ws.root).map((p) => p.id)]))
  if (known.has(paneId)) return
  known.add(paneId)
  const panel = el?.closest<HTMLElement>('[data-panel]')
  if (!el || !panel || reduced) return
  const before = !!panel.previousElementSibling?.hasAttribute('data-separator')
  const row = getComputedStyle(panel.parentElement!).flexDirection !== 'column'
  const from = row ? (before ? 'inset(0 100% 0 0)' : 'inset(0 0 0 100%)') : (before ? 'inset(0 0 100% 0)' : 'inset(100% 0 0 0)')
  const css = getComputedStyle(el)
  el.animate({ clipPath: [from, 'inset(0)'] }, { duration: 200, easing: css.getPropertyValue('--ease-out-quint').trim() || 'ease-out' })
}
