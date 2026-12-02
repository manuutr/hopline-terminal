import { LayoutGrid, Save } from 'lucide-react'
import { registerActions } from '../../lib/actions'
import { useUi } from '../../store'
import { lastLayout, openLayoutsDialog, saveLayoutAs, updateLayout, useLayouts } from './store'
import { openLaunchLayout } from './open'

let installed = false
/** Layouts: palette commands and the View › Layouts menu. Loads the list and, at launch, the last layout. */
export function installLayoutActions(): void {
  if (installed) return
  installed = true
  registerActions([
    {
      id: 'layout.saveAs',
      title: 'Save layout as…',
      category: 'Tabs and panes',
      icon: Save,
      keywords: 'layouts save tabs splits panes arrangement',
      menu: { label: '&Save layout as…' },
      when: () => useUi.getState().workspaces.length > 0,
      run: () => void saveLayoutAs()
    },
    {
      id: 'layout.open',
      title: 'Open layout…',
      category: 'Tabs and panes',
      icon: LayoutGrid,
      keywords: 'layouts saved tabs splits manage rename delete restore',
      keys: ['Mod+Alt+O'],
      menu: { label: '&Open layout…' },
      run: () => openLayoutsDialog()
    },
    {
      id: 'layout.update',
      title: () => {
        const l = lastLayout()
        return l ? `Update layout ${l.name} with current` : 'Update layout with current'
      },
      category: 'Tabs and panes',
      icon: Save,
      keywords: 'layouts save overwrite tabs splits',
      menu: { label: '&Update layout with current' },
      when: () => !!lastLayout() && useUi.getState().workspaces.length > 0,
      run: () => {
        const l = lastLayout()
        if (l) void updateLayout(l.id)
      }
    }
  ])
  void useLayouts
    .getState()
    .load()
    .then(async () => {
      // "Reopen last layout on launch" waits for sessions and the vault state to be known.
      if (!useUi.getState().loaded) await new Promise<void>((r) => { const off = useUi.subscribe((s) => { if (s.loaded) { off(); r() } }) })
      await openLaunchLayout()
    })
}
