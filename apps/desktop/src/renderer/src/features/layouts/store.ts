import { create } from 'zustand'
import { LAYOUT_LIMITS, LAYOUTS_DEFAULT, type LayoutStore, type SavedLayout } from '@shared/ux'
import { notifyError } from '../../lib/connect'
import { toast } from '../../lib/notify'
import { askConfirm } from '../../lib/confirm'
import { askText } from '../../lib/prompt'
import { captureLayout, nameList, type Capture } from '../../lib/saved-layouts'
import { useUi } from '../../store'

/**
 * Saved layouts ("Layouts" in the UI; "workspace" already means workspace chat). The list lives in
 * main under its own settings key (main/ux.ts validates every write); this mirrors it.
 */
interface LayoutsState extends LayoutStore {
  loaded: boolean
  dialogOpen: boolean
  load: () => Promise<void>
  /** Replace the stored list; returns false (after a toast) when main refused it. */
  write: (next: LayoutStore) => Promise<boolean>
}

export const useLayouts = create<LayoutsState>((set, get) => ({
  ...LAYOUTS_DEFAULT,
  loaded: false,
  dialogOpen: false,
  load: async () => {
    try {
      set({ ...(await window.hopline.ux.layouts.get()), loaded: true })
    } catch {
      set({ loaded: true })
    }
  },
  write: async (next) => {
    try {
      const stored = await window.hopline.ux.layouts.set(next)
      set({ ...stored, loaded: true })
      return true
    } catch (e) {
      notifyError('Could not save layouts', e)
      void get().load()
      return false
    }
  }
}))

export const openLayoutsDialog = (): void => useLayouts.setState({ dialogOpen: true })

export const lastLayout = (): SavedLayout | undefined => {
  const s = useLayouts.getState()
  return s.items.find((l) => l.id === s.lastId)
}

/** The current window as a layout: saved sessions only. */
export function captureCurrent(): Capture {
  const s = useUi.getState()
  return captureLayout({
    workspaces: s.workspaces,
    activeIndex: s.workspaces.findIndex((w) => w.id === s.activeWsId),
    sessionOf: (tabId) => {
      const t = s.tabs.find((x) => x.tabId === tabId)
      if (!t) return undefined
      const saved = s.sessions.find((x) => x.id === t.sessionId)
      return saved ? { id: saved.id, name: saved.name, saved: true } : { id: t.sessionId, name: t.title, saved: false }
    }
  })
}

const skippedNote = (c: Capture): string | undefined =>
  c.skipped.length ? `Left out ${nameList(c.skipped)}: quick connect tabs are not saved sessions. Use Save as session on the tab to keep one.` : undefined

function nothingToSave(c: Capture): boolean {
  if (c.tabs.length) return false
  toast('Nothing to save', { description: c.skipped.length ? skippedNote(c) : 'Open a saved session first. A layout keeps tabs, splits and the session in each pane.' })
  return true
}

const defaultName = (): string => {
  const items = useLayouts.getState().items
  for (let n = items.length + 1; ; n++) if (!items.some((l) => l.name === `Layout ${n}`)) return `Layout ${n}`
}

/** "Save layout as…": ask for a name, then store the current tabs. A taken name asks before replacing. */
export async function saveLayoutAs(): Promise<void> {
  const c = captureCurrent()
  if (nothingToSave(c)) return
  const name = (await askText('Save layout as', defaultName(), { description: 'Keeps the open tabs, their splits and the saved session in each pane.' }))?.trim().slice(0, LAYOUT_LIMITS.name)
  if (!name) return
  const st = useLayouts.getState()
  const same = st.items.find((l) => l.name.toLowerCase() === name.toLowerCase())
  if (same && !(await askConfirm(`Replace ${same.name}?`, 'A layout with this name exists. Its tabs are replaced with the current ones.', 'Replace'))) return
  if (!same && st.items.length >= LAYOUT_LIMITS.layouts) return void toast.error('Too many layouts', { description: `Delete one first (the limit is ${LAYOUT_LIMITS.layouts}).` })
  // Capture again: the window may have changed while the name was asked for.
  const now = captureCurrent()
  if (nothingToSave(now)) return
  const layout: SavedLayout = { id: same?.id ?? crypto.randomUUID(), name, savedAt: Date.now(), tabs: now.tabs, active: now.active, names: now.names }
  const items = same ? st.items.map((l) => (l.id === same.id ? layout : l)) : [...st.items, layout]
  if (await st.write({ lastId: layout.id, items })) toast.success(`Saved layout ${name}`, { description: skippedNote(now) })
}

/** "Update layout with current": same name, the current tabs. */
export async function updateLayout(id: string): Promise<void> {
  const st = useLayouts.getState()
  const old = st.items.find((l) => l.id === id)
  if (!old) return
  const c = captureCurrent()
  if (nothingToSave(c)) return
  const layout: SavedLayout = { ...old, savedAt: Date.now(), tabs: c.tabs, active: c.active, names: c.names }
  if (await st.write({ lastId: id, items: st.items.map((l) => (l.id === id ? layout : l)) })) toast.success(`Updated layout ${old.name}`, { description: skippedNote(c) })
}

export async function renameLayout(id: string): Promise<void> {
  const old = useLayouts.getState().items.find((l) => l.id === id)
  if (!old) return
  const name = (await askText('Rename layout', old.name))?.trim().slice(0, LAYOUT_LIMITS.name)
  if (!name || name === old.name) return
  const st = useLayouts.getState()
  if (st.items.some((l) => l.id !== id && l.name.toLowerCase() === name.toLowerCase())) return void toast.error(`A layout named ${name} exists`, { description: 'Pick another name.' })
  await st.write({ lastId: st.lastId, items: st.items.map((l) => (l.id === id ? { ...l, name } : l)) })
}

export async function deleteLayout(id: string): Promise<void> {
  const old = useLayouts.getState().items.find((l) => l.id === id)
  if (!old) return
  if (!(await askConfirm(`Delete layout ${old.name}?`, 'Only the saved layout is deleted. Open tabs and sessions stay as they are.', 'Delete', { keepFocus: true }))) return
  const st = useLayouts.getState()
  await st.write({ lastId: st.lastId === id ? null : st.lastId, items: st.items.filter((l) => l.id !== id) })
}
