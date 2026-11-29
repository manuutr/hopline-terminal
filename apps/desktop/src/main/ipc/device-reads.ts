import { z } from 'zod'
import type { DeviceReads } from '../productivity/device-reads'
import { handler as h, type Handler } from '.'
import type { Owns } from './productivity'

const Tab = z.object({ tabId: z.string().min(1).max(64) }).strict()

/**
 * Neighbours and change checks of the asking window's own tabs. The renderer names a tab, never a
 * command: main picks the read-only commands for the tab's platform and runs them through the guard.
 */
export function deviceReadHandlers(reads: DeviceReads, owns: Owns): Record<string, Handler> {
  const mine = (tabId: string, sender: object) => {
    if (!owns(tabId, sender)) throw new Error('This session is not open in this window')
    return tabId
  }
  return {
    'device:neighbors': h(Tab, ({ tabId }, e) => reads.neighbors(mine(tabId, e.sender))),
    'device:checkPlan': h(Tab, ({ tabId }, e) => reads.plan(mine(tabId, e.sender))),
    'device:checkBefore': h(Tab, ({ tabId }, e) => reads.before(mine(tabId, e.sender))),
    'device:checkAfter': h(Tab, ({ tabId }, e) => reads.after(mine(tabId, e.sender))),
    'device:checkForget': h(Tab, ({ tabId }, e) => reads.forget(mine(tabId, e.sender)))
  }
}
