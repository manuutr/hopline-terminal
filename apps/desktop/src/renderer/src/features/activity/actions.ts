import { Inbox, SkipForward } from 'lucide-react'
import { registerActions } from '../../lib/actions'
import { jumpNext, jumpTo } from './jump'
import { activityNow, openActivity, useActivity, wireActivity } from './store'

let installed = false
/**
 * The activity list: its palette commands and keys, its wiring to the live stores, and the click on
 * a desktop notification (main sends which tab it was about; the window only navigates there).
 */
export function installActivity(): void {
  if (installed) return
  installed = true
  wireActivity()
  registerActions([
    {
      id: 'activity.next',
      title: 'Go to next item that needs you',
      category: 'Tabs and panes',
      icon: SkipForward,
      keywords: 'activity needs you approval inbox next pending attention',
      // Mod+Alt+N: free on both platforms and of every device key (Ctrl+N is CLI history).
      keys: ['Mod+Alt+N'],
      noRepeat: true,
      paletteWhen: () => activityNow().needs.length > 0,
      run: jumpNext
    },
    {
      id: 'activity.open',
      title: 'Show activity (needs you, finished)',
      category: 'Tabs and panes',
      icon: Inbox,
      keywords: 'activity needs you inbox approvals finished answers fleet watch',
      noRepeat: true,
      run: () => openActivity(!useActivity.getState().open)
    }
  ])
  window.netaira.ux.onReveal((r) => {
    if (r.what === 'fleet') return jumpTo({ kind: 'fleet' })
    if (!r.tabId) return
    // The row that still needs you on that tab (its card gets the focus), else the tab itself.
    const need = activityNow().needs.find((n) => n.tabId === r.tabId)
    if (need) return jumpTo(need)
    jumpTo({ kind: r.what === 'answer' ? 'answer' : 'command', tabId: r.tabId })
  })
}
