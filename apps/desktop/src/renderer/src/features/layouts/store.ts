import { create } from 'zustand'
import { LAYOUT_LIMITS, LAYOUTS_DEFAULT, type LayoutStore, type SavedLayout } from '@shared/ux'
import { notifyError } from '../../lib/connect'
import { toast } from '../../lib/notify'
import { askConfirm } from '../../lib/confirm'
import { askText } from '../../lib/prompt'
import { captureLayout, nameList, tooLarge, type Capture } from '../../lib/saved-layouts'
import { useUi } from '../../store'

/**
 * Saved layouts ("Layouts" in the UI; "workspace" already means workspace chat). The list lives in
 * main under its own settings key (main/ux.ts validates every write); this mirrors it.
 */
interface LayoutsState extends LayoutStore {
  loaded: boolean
  dialogOpen: boolean
  load: () => Promise<void>
  /**
   * Change the stored list. `f` gets main's current list (another window may have changed it since
   * this one loaded) and returns the new one, or null to change nothing. False when main refused it.
   */
  write: (f: (cur: LayoutStore) => LayoutStore | null) => Promise<boolean>
}

export const useLayouts = create<LayoutsState>((set, get) => ({
  ...LAYOUTS_DEFAULT,
  loaded: false,
  dialogOpen: false,
  load: async () => {
    try {
      set({ ...(await window.netaira.ux.layouts.get()), loaded: true })
    } catch {
      set({ loaded: true })
    }
  },
  write: async (f) => {
    try {
      const cur = await window.netaira.ux.layouts.get()
      const next = f(cur)
      if (!next) {
        set({ ...cur, loaded: true })
        return false
      }
      const stored = await window.netaira.ux.layouts.set(next)
      set({ ...stored, loaded: true })
      return true
    } catch (e) {
      notifyError('Could not save layouts', e)
      void get().load()
      return false
    }
  }
}))

export const openLayoutsDialog = (): void => {
  useLayouts.setState({ dialogOpen: true })
  void useLayouts.getState().load()
}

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
  if (!c.tabs.length) {
    toast('Nothing to save', { description: c.skipped.length ? skippedNote(c) : 'Open a saved session first. A layout keeps tabs, splits and the session in each pane.' })
    return true
  }
  const tooBig = tooLarge(c)
  if (tooBig) toast.error('This window is too large to save as a layout', { description: tooBig })
  return !!tooBig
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
  await useLayouts.getState().load()
  const st = useLayouts.getState()
  const same = st.items.find((l) => l.name.toLowerCase() === name.toLowerCase())
  if (same && !(await askConfirm(`Replace ${same.name}?`, 'A layout with this name exists. Its tabs are replaced with the current ones.', 'Replace'))) return
  if (!same && st.items.length >= LAYOUT_LIMITS.layouts) return void toast.error('Too many layouts', { description: `Delete one first (the limit is ${LAYOUT_LIMITS.layouts}).` })
  // Capture again: the window may have changed while the name was asked for.
  const now = captureCurrent()
  if (nothingToSave(now)) return
  const layout: SavedLayout = { id: same?.id ?? crypto.randomUUID(), name, savedAt: Date.now(), tabs: now.tabs, active: now.active, names: now.names }
  const ok = await st.write((cur) => {
    const hit = cur.items.find((l) => l.name.toLowerCase() === name.toLowerCase())
    const saved = { ...layout, id: hit?.id ?? layout.id }
    return { lastId: saved.id, items: hit ? cur.items.map((l) => (l.id === hit.id ? saved : l)) : [...cur.items, saved] }
  })
  if (ok) toast.success(`Saved layout ${name}`, { description: skippedNote(now) })
}

/** "Update layout with current": same name, the current tabs. */
export async function updateLayout(id: string): Promise<void> {
  const st = useLayouts.getState()
  const old = st.items.find((l) => l.id === id)
  if (!old) return
  const c = captureCurrent()
  if (nothingToSave(c)) return
  const ok = await st.write((cur) =>
    cur.items.some((l) => l.id === id) ? { lastId: id, items: cur.items.map((l) => (l.id === id ? { ...l, savedAt: Date.now(), tabs: c.tabs, active: c.active, names: c.names } : l)) } : null
  )
  if (ok) toast.success(`Updated layout ${old.name}`, { description: skippedNote(c) })
  else if (!useLayouts.getState().items.some((l) => l.id === id)) toast.error(`Layout ${old.name} was deleted`, { description: 'Save the current tabs as a new layout instead.' })
}

export async function renameLayout(id: string): Promise<void> {
  const old = useLayouts.getState().items.find((l) => l.id === id)
  if (!old) return
  const name = (await askText('Rename layout', old.name))?.trim().slice(0, LAYOUT_LIMITS.name)
  if (!name || name === old.name) return
  let taken = false
  await useLayouts.getState().write((cur) => {
    taken = cur.items.some((l) => l.id !== id && l.name.toLowerCase() === name.toLowerCase())
    return taken ? null : { lastId: cur.lastId, items: cur.items.map((l) => (l.id === id ? { ...l, name } : l)) }
  })
  if (taken) toast.error(`A layout named ${name} exists`, { description: 'Pick another name.' })
}

export async function deleteLayout(id: string): Promise<void> {
  const old = useLayouts.getState().items.find((l) => l.id === id)
  if (!old) return
  if (!(await askConfirm(`Delete layout ${old.name}?`, 'Only the saved layout is deleted. Open tabs and sessions stay as they are.', 'Delete', { keepFocus: true }))) return
  await useLayouts.getState().write((cur) => ({ lastId: cur.lastId === id ? null : cur.lastId, items: cur.items.filter((l) => l.id !== id) }))
}
