import { describe, expect, it } from 'vitest'
import { uxHandlers } from '../src/main/ipc/ux'
import { LayoutStoreSchema, UxStore } from '../src/main/ux'
import { pane, type LayoutNode } from '../src/renderer/src/lib/layout'
import { captureLayout, connectOrder, layoutSummary, nameList, planOpen, tooLarge, type PaneSession } from '../src/renderer/src/lib/saved-layouts'
import type { LayoutStore, SavedLayout } from '@shared/ux'

const split = (dir: 'row' | 'column', children: LayoutNode[], sizes = children.map(() => 100 / children.length)): LayoutNode => ({ type: 'split', id: 's' + Math.random(), dir, children, sizes })

// tab id → session
const S: Record<string, PaneSession> = {
  t1: { id: 'core', name: 'core-sw1', saved: true },
  t2: { id: 'quick-1', name: 'admin@10.0.0.9', saved: false },
  t3: { id: 'eos', name: 'dist-eos1', saved: true },
  t4: { id: 'junos', name: 'edge-mx1', saved: true }
}
const sessionOf = (t: string) => S[t]

describe('capturing a window as a layout', () => {
  it('keeps saved sessions and empty panes, drops quick connect panes, collapses splits and keeps focus', () => {
    const a = pane('t1', 'pa')
    const q = pane('t2', 'pq')
    const e = pane('t3', 'pe')
    const empty = pane(null, 'px')
    const ws1 = { root: split('row', [a, split('column', [q, e], [40, 60])], [30, 70]), focusedPaneId: 'pe' }
    const ws2 = { root: split('row', [pane('t2', 'pq2'), empty]), focusedPaneId: 'pq2' } // only a quick pane + an empty one
    const ws3 = { root: split('column', [pane('t4', 'pj'), empty]), focusedPaneId: 'px' }
    const c = captureLayout({ workspaces: [ws1, ws2, ws3], activeIndex: 1, sessionOf })
    expect(c.skipped).toEqual(['admin@10.0.0.9', 'admin@10.0.0.9'])
    expect(c.tabs).toHaveLength(2)
    // row(core, column(quick, eos)) → row(core, eos), sizes kept for the remaining children.
    expect(c.tabs[0]).toEqual({ tree: { split: 'row', sizes: [30, 70], children: [{ pane: 'core' }, { pane: 'eos' }] }, focus: 1 })
    expect(c.tabs[1]).toEqual({ tree: { split: 'column', sizes: [50, 50], children: [{ pane: 'junos' }, { pane: null }] }, focus: 1 })
    // The active tab had nothing to keep: the nearest earlier kept tab becomes active.
    expect(c.active).toBe(0)
    expect(c.names).toEqual({ core: 'core-sw1', eos: 'dist-eos1', junos: 'edge-mx1' })
  })

  it('explains a window over the stored limits in plain words before main would refuse it', () => {
    const wide = { split: 'row' as const, sizes: Array(17).fill(100 / 17), children: Array.from({ length: 17 }, () => ({ pane: null })) }
    expect(tooLarge({ tabs: [{ tree: wide, focus: 0 }] })).toMatch(/up to 16 panes side by side/)
    expect(tooLarge({ tabs: Array.from({ length: 33 }, () => ({ tree: { pane: 'a' }, focus: 0 })) })).toMatch(/up to 32 tabs/)
    expect(tooLarge({ tabs: [{ tree: { pane: 'a' }, focus: 0 }] })).toBeUndefined()
  })

  it('has nothing to save when only quick connect tabs are open', () => {
    const c = captureLayout({ workspaces: [{ root: pane('t2', 'p'), focusedPaneId: 'p' }], activeIndex: 0, sessionOf })
    expect(c.tabs).toEqual([])
    expect(c.skipped).toEqual(['admin@10.0.0.9'])
  })
})

const saved: SavedLayout = {
  id: 'l1',
  name: 'Core',
  savedAt: 1,
  active: 2,
  names: { core: 'core-sw1', eos: 'dist-eos1', gone: 'old-r1', gone2: 'old-r2' },
  tabs: [
    { tree: { split: 'row', sizes: [30, 70], children: [{ pane: 'gone' }, { split: 'column', sizes: [50, 50], children: [{ pane: 'core' }, { pane: 'eos' }] }] }, focus: 2 },
    { tree: { pane: 'gone2' }, focus: 0 },
    { tree: { split: 'row', sizes: [50, 50], children: [{ pane: 'gone' }, { pane: null }] }, focus: 0 }
  ]
}

describe('planning to open a layout', () => {
  it('skips deleted sessions by name, drops tabs left empty and keeps the focused session', () => {
    const p = planOpen(saved, (id) => id === 'core' || id === 'eos')
    expect(p.missing.sort()).toEqual(['old-r1', 'old-r2'])
    expect(p.tabs).toEqual([{ tree: { split: 'column', sizes: [50, 50], children: [{ pane: 'core' }, { pane: 'eos' }] }, focusSession: 'eos' }])
    // The active tab (index 2) was dropped: the nearest earlier one that is left.
    expect(p.active).toBe(0)
  })

  it('opens nothing when every session is gone', () => {
    expect(planOpen(saved, () => false).tabs).toEqual([])
  })

  it('names the panes and tabs for the list', () => {
    expect(layoutSummary(saved)).toBe('3 tabs · 6 panes')
    expect(nameList(['a', 'b'])).toBe('a and b')
    expect(nameList(['a', 'b', 'c', 'd', 'e'])).toBe('a, b, c and 2 more')
  })
})

describe('connect order', () => {
  it('connects the focused pane of the active tab first, then its other panes, then the other tabs', () => {
    const groups = [
      { tabIds: ['a1', 'a2'], focusedTabId: 'a2' },
      { tabIds: ['b1', 'b2', 'b3'], focusedTabId: 'b3' },
      { tabIds: [], focusedTabId: null }
    ]
    expect(connectOrder(groups, 1)).toEqual(['b3', 'b1', 'b2', 'a2', 'a1'])
  })
})

describe('layout storage in main', () => {
  const mem = () => {
    const m = new Map<string, string>()
    return { store: new UxStore({ getSetting: (k: string) => m.get(k), setSetting: (k: string, v: string | null) => void (v === null ? m.delete(k) : m.set(k, v)) }), m }
  }
  const good: LayoutStore = { lastId: 'l1', items: [{ ...saved, names: { core: 'core-sw1' } }] }

  it('round-trips a valid list and drops a lastId that names no layout', () => {
    const { store } = mem()
    expect(store.layouts()).toEqual({ lastId: null, items: [] })
    expect(store.setLayouts(good)).toEqual(good)
    expect(store.setLayouts({ lastId: 'nope', items: good.items }).lastId).toBeNull()
    expect(() => store.setLayouts({ lastId: null, items: [good.items[0]!, good.items[0]!] })).toThrow(/same id/)
  })

  it('refuses quick connect sessions, mismatched sizes, deep nesting and unknown fields', () => {
    const withTree = (tree: unknown) => ({ lastId: null, items: [{ ...saved, tabs: [{ tree, focus: 0 }] }] })
    expect(LayoutStoreSchema.safeParse(withTree({ pane: 'quick-abc' })).success).toBe(false)
    expect(LayoutStoreSchema.safeParse(withTree({ split: 'row', sizes: [100], children: [{ pane: 'a' }, { pane: 'b' }] })).success).toBe(false)
    expect(LayoutStoreSchema.safeParse(withTree({ split: 'diagonal', sizes: [50, 50], children: [{ pane: 'a' }, { pane: 'b' }] })).success).toBe(false)
    expect(LayoutStoreSchema.safeParse(withTree({ pane: 'a', host: '10.0.0.1' })).success).toBe(false)
    let deep: unknown = { pane: 'a' }
    for (let i = 0; i < 9; i++) deep = { split: 'row', sizes: [50, 50], children: [deep, { pane: null }] }
    expect(LayoutStoreSchema.safeParse(withTree(deep)).success).toBe(false)
    expect(LayoutStoreSchema.safeParse({ lastId: null, items: [{ ...saved, name: ' ' }] }).success).toBe(false)
    expect(LayoutStoreSchema.safeParse({ lastId: null, items: [{ ...saved, tabs: [] }] }).success).toBe(false)
    expect(LayoutStoreSchema.safeParse(good).success).toBe(true)
  })

  it('reads a damaged stored value as no layouts', () => {
    const { store, m } = mem()
    m.set('ux.layouts', '{"lastId":null,"items":[{"id":"x"}]}')
    expect(store.layouts()).toEqual({ lastId: null, items: [] })
  })

  it('answers "reopen on launch" once per run, and only with the setting on', async () => {
    const lab = { start: async () => ({}) as never, info: () => ({}) as never }
    const pickers = { openTheme: async () => null, saveTheme: async () => null, openRules: async () => null, saveRules: async () => null }
    const { store } = mem()
    store.setLayouts(good)
    let on = false
    const h = uxHandlers(store, lab, pickers, { reopenLastLayout: () => on })
    const launch = () => h['ux:layouts:launch']!.fn(undefined as never, { sender: {} } as never)
    expect(await launch()).toBeNull()
    on = true
    expect(await launch()).toBeNull() // already answered for this run
    const fresh = uxHandlers(store, lab, pickers, { reopenLastLayout: () => true })
    expect(await fresh['ux:layouts:launch']!.fn(undefined as never, { sender: {} } as never)).toMatchObject({ id: 'l1' })
    expect(() => h['ux:layouts:set']!.schema.parse({ lastId: null, items: [{ ...saved, tabs: [{ tree: { pane: 'quick-1' }, focus: 0 }] }] })).toThrow()
  })
})
