/**
 * Saved layouts ("Layouts" in the UI): capture the window's tabs and splits, and plan reopening
 * them. Pure functions (no React, no store, no IPC) so they are unit tested. Storage and
 * validation live in main (main/ux.ts); the store applies the plan (store.ts `openLayout`).
 */
import { LAYOUT_LIMITS, treeDepth, treePanes, type LayoutTree, type SavedLayout, type SavedLayoutTab } from '@shared/ux'
import { normalizeSizes, type LayoutNode, type SerializedNode } from './layout'

/** What a terminal tab points at when a layout is captured. */
export type PaneSession = { id: string; name: string; saved: boolean }

export interface CaptureInput {
  workspaces: { root: LayoutNode; focusedPaneId: string }[]
  activeIndex: number
  /** The session behind a terminal tab; undefined for a tab that is gone. */
  sessionOf: (tabId: string) => PaneSession | undefined
}

export interface Capture {
  tabs: SavedLayoutTab[]
  active: number
  names: Record<string, string>
  /** Names of the quick-connect panes that were left out (they are not saved sessions). */
  skipped: string[]
}

/**
 * One tab's tree with only saved sessions and empty panes kept, splits left with one child
 * collapsed, and the focused pane's new reading-order index. Null when no saved session is left.
 */
export function captureTab(root: LayoutNode, focusedPaneId: string, sessionOf: CaptureInput['sessionOf'], skipped: string[], names: Record<string, string>): SavedLayoutTab | null {
  let kept = 0
  let live = 0
  let focus = 0
  const rec = (n: LayoutNode): LayoutTree | null => {
    if (n.type === 'pane') {
      let pane: string | null = null
      if (n.tabId) {
        const s = sessionOf(n.tabId)
        if (!s) return null
        if (!s.saved) {
          skipped.push(s.name)
          return null
        }
        pane = s.id
        names[s.id] = s.name
        live++
      }
      if (n.id === focusedPaneId) focus = kept
      kept++
      return { pane }
    }
    const children: LayoutTree[] = []
    const sizes: number[] = []
    n.children.forEach((c, i) => {
      const m = rec(c)
      if (m) {
        children.push(m)
        sizes.push(n.sizes[i] ?? 0)
      }
    })
    if (!children.length) return null
    if (children.length === 1) return children[0]!
    return { split: n.dir, sizes: normalizeSizes(sizes), children }
  }
  const tree = rec(root)
  return tree && live > 0 ? { tree, focus } : null
}

/** The whole window: every tab in order, the active one, and what was skipped. */
export function captureLayout(input: CaptureInput): Capture {
  const skipped: string[] = []
  const names: Record<string, string> = {}
  const tabs: SavedLayoutTab[] = []
  let active = 0
  input.workspaces.forEach((w, i) => {
    const t = captureTab(w.root, w.focusedPaneId, input.sessionOf, skipped, names)
    if (!t) return
    // The active tab, or the nearest kept one before it when it had only quick connect panes.
    if (i <= input.activeIndex) active = tabs.length
    tabs.push(t)
  })
  return { tabs, active, names, skipped }
}

/** Why a capture is over main's limits (a plain sentence), or undefined when it fits. */
export function tooLarge(c: Pick<Capture, 'tabs'>): string | undefined {
  const L = LAYOUT_LIMITS
  if (c.tabs.length > L.tabs) return `A layout holds up to ${L.tabs} tabs; this window has ${c.tabs.length} with saved sessions.`
  const wide = (t: LayoutTree): boolean => !('pane' in t) && (t.children.length > L.children || t.children.some(wide))
  for (const t of c.tabs) {
    if (treePanes(t.tree).length > L.panes) return `A tab in a layout holds up to ${L.panes} panes.`
    if (treeDepth(t.tree) > L.depth) return `Splits in a layout nest up to ${L.depth} levels deep.`
    if (wide(t.tree)) return `A split in a layout holds up to ${L.children} panes side by side.`
  }
  return undefined
}

export interface OpenPlan {
  tabs: { tree: SerializedNode; focusSession: string | null }[]
  /** Index into `tabs`. */
  active: number
  /** Names of the sessions that were deleted since the layout was saved (skipped). */
  missing: string[]
}

/**
 * What to open: each tab with deleted sessions dropped (splits collapse), tabs left empty dropped,
 * and the focused pane carried over as its session id (the tree's ids are new when rebuilt).
 */
export function planOpen(layout: Pick<SavedLayout, 'tabs' | 'active' | 'names'>, exists: (sessionId: string) => boolean): OpenPlan {
  const missing = new Set<string>()
  const tabs: OpenPlan['tabs'] = []
  let active = 0
  layout.tabs.forEach((t, i) => {
    const focusSession = treePanes(t.tree)[t.focus] ?? null
    let live = 0
    const rec = (d: LayoutTree): LayoutTree | null => {
      if ('pane' in d) {
        if (d.pane === null) return d
        if (!exists(d.pane)) {
          missing.add(layout.names[d.pane] ?? 'a deleted session')
          return null
        }
        live++
        return d
      }
      const kept: { c: LayoutTree; s: number }[] = []
      d.children.forEach((c, j) => {
        const m = rec(c)
        if (m) kept.push({ c: m, s: d.sizes[j] ?? 0 })
      })
      if (!kept.length) return null
      if (kept.length === 1) return kept[0]!.c
      return { split: d.split, sizes: normalizeSizes(kept.map((k) => k.s)), children: kept.map((k) => k.c) }
    }
    const tree = rec(t.tree)
    if (!tree || !live) return
    if (i <= layout.active) active = tabs.length
    tabs.push({ tree, focusSession: focusSession && exists(focusSession) ? focusSession : null })
  })
  return { tabs, active, missing: [...missing] }
}

/**
 * The order terminals connect in after a layout opens: the focused pane of the active tab first,
 * then the rest of that tab, then the other tabs left to right (each focused pane first).
 */
export function connectOrder(groups: { tabIds: string[]; focusedTabId: string | null }[], activeIndex: number): string[] {
  const ordered = [groups[activeIndex], ...groups.filter((_, i) => i !== activeIndex)].filter((g): g is (typeof groups)[number] => !!g)
  const out: string[] = []
  for (const g of ordered) {
    if (g.focusedTabId && g.tabIds.includes(g.focusedTabId)) out.push(g.focusedTabId)
    for (const id of g.tabIds) if (id !== g.focusedTabId) out.push(id)
  }
  return out
}

/** "core-sw1, dist-eos1 and 2 more". */
export function nameList(names: string[], max = 3): string {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length <= max) return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`
}

/** "2 tabs · 5 panes". */
export function layoutSummary(l: Pick<SavedLayout, 'tabs'>): string {
  const p = l.tabs.reduce((n, t) => n + treePanes(t.tree).length, 0)
  return `${l.tabs.length} ${l.tabs.length === 1 ? 'tab' : 'tabs'} · ${p} ${p === 1 ? 'pane' : 'panes'}`
}
