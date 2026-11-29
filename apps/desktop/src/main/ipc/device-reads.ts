import { z } from 'zod'
import type { DeviceReads } from '../productivity/device-reads'
import { handler as h, type Handler } from '.'
import type { Owns } from './productivity'

const tabId = z.string().min(1).max(64)
const Tab = z.object({ tabId }).strict()
/** Which checks to take (ids, not commands): main maps them to the platform's commands. */
const Before = z.object({ tabId, checks: z.array(z.enum(['interfaces', 'bgp', 'ospf', 'routes'])).min(1).max(4).optional() }).strict()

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
    'device:checkBefore': h(Before, ({ tabId, checks }, e) => reads.before(mine(tabId, e.sender), checks)),
    'device:checkAfter': h(Tab, ({ tabId }, e) => reads.after(mine(tabId, e.sender))),
    'device:cancel': h(Tab, ({ tabId }, e) => reads.cancel(mine(tabId, e.sender))),
    'device:checkForget': h(Tab, ({ tabId }, e) => reads.forget(mine(tabId, e.sender)))
  }
}
