import { useMemo } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { deriveActivity, finishedId, needIds, type Activity, type ActivityInput, type ActivityThread, type FinishedEvent } from '../../lib/activity'
import { elapsed } from '../../lib/time'
import { activeTab, sessionById, useUi } from '../../store'
import { useAi } from '../ai/store'
import { fleetSummary } from '../fleet/summary'
import { useFleet } from '../fleet/store'
import { useLive, patchLive } from '../liveness/store'
import { useDetect } from '../sessions/PlatformDetect'
import { setWatchChangeListener, useDevice } from '../device/store'

/**
 * The window's activity list (lib/activity.ts derives it). This store holds only what the live
 * stores forget: when a needs-you row first appeared, and the finished events nobody has seen yet.
 * Nothing is persisted; another window has its own list.
 */
interface ActivityState {
  /** Finished events not seen yet (one per kind and tab: a newer one replaces the older). */
  finished: FinishedEvent[]
  /** First-seen time of each needs-you and working row, by id. */
  since: Record<string, number>
  /** The status bar popover. */
  open: boolean
}

export const useActivity = create<ActivityState>(() => ({ finished: [], since: {}, open: false }))

export const openActivity = (open = true): void => useActivity.setState({ open })

/** Record a finished event (the long-command row lives in the liveness store instead). */
export function noteFinished(e: Omit<FinishedEvent, 'at'> & { at?: number }): void {
  const ev: FinishedEvent = { ...e, at: e.at ?? Date.now() }
  const id = finishedId(ev)
  useActivity.setState((s) => ({ finished: [...s.finished.filter((x) => finishedId(x) !== id), ev] }))
}

/** A row was seen (jumped to, or its tab or view came up): it leaves the list. */
export function clearFinished(match: (e: Pick<FinishedEvent, 'kind' | 'tabId'>) => boolean): void {
  const s = useActivity.getState()
  if (s.finished.some(match)) useActivity.setState({ finished: s.finished.filter((e) => !match(e)) })
  const live = useLive.getState()
  for (const [tabId, l] of Object.entries(live)) if (l.finished && match({ kind: 'command', tabId })) patchLive(tabId, { finished: undefined })
}

export const clearAllFinished = (): void => clearFinished(() => true)

/** The assistant's state per tab, from its thread: only ids and flags, never text. */
export function threadOf(t: ReturnType<typeof useAi.getState>['byTab'][string] | undefined): ActivityThread | undefined {
  if (!t) return undefined
  let approval: string | undefined
  let confirm: string | undefined
  for (const e of t.entries) {
    if (e.kind !== 'proposal') continue
    if (e.state === 'pending') approval = e.id
    else if (e.change?.actions?.length) confirm = e.id
  }
  const working = !!t.runId
  return approval || confirm || working ? { ...(approval ? { approval } : {}), ...(confirm ? { confirm } : {}), ...(working ? { working } : {}) } : undefined
}

/** A compact, comparable form of every tab's thread (selectors return it, so a streamed token re-renders nothing). */
const threadsKey = (byTab: ReturnType<typeof useAi.getState>['byTab']): string => {
  const out: Record<string, ActivityThread> = {}
  for (const [tabId, t] of Object.entries(byTab)) {
    const th = threadOf(t)
    if (th) out[tabId] = th
  }
  return JSON.stringify(out)
}

function tabsInput(): ActivityInput['tabs'] {
  const ui = useUi.getState()
  const detecting = useDetect.getState().detecting
  // Tab-strip order: workspaces left to right, then the terminals in each.
  const order = new Map<string, number>()
  ui.workspaces.forEach((w, i) => {
    const ids: string[] = []
    const walk = (n: typeof w.root): void => void (n.type === 'pane' ? n.tabId && ids.push(n.tabId) : n.children.forEach(walk))
    walk(w.root)
    ids.forEach((id, j) => order.set(id, i * 1000 + j))
  })
  return ui.tabs
    .map((t) => {
      const s = sessionById(ui, t.sessionId)
      return { tabId: t.tabId, name: t.title || s?.name || 'Session', state: t.state, detail: t.detail, platformUnknown: !detecting[t.tabId] && s?.platform === 'auto' }
    })
    .sort((a, b) => (order.get(a.tabId) ?? 1e9) - (order.get(b.tabId) ?? 1e9))
}

function commandEvents(): FinishedEvent[] {
  return Object.entries(useLive.getState()).flatMap(([tabId, l]) => (l.finished ? [{ kind: 'command' as const, tabId, at: l.finished.finishedAt, ms: l.finished.ms }] : []))
}

/** The activity list now (for actions and jumps, outside React). */
export function activityNow(): Activity {
  const s = useActivity.getState()
  return deriveActivity(
    { tabs: tabsInput(), threads: JSON.parse(threadsKey(useAi.getState().byTab)), finished: [...s.finished, ...commandEvents()], since: s.since, now: Date.now() },
    (ms) => elapsed(ms)
  )
}

/** The activity list, re-derived only when something it shows changes. */
export function useActivityList(): Activity {
  const threads = useAi((s) => threadsKey(s.byTab))
  const tabs = useUi((s) => s.tabs)
  const workspaces = useUi((s) => s.workspaces)
  const sessions = useUi((s) => s.sessions)
  const quick = useUi((s) => s.quick)
  const detecting = useDetect((s) => s.detecting)
  // A primitive per finished command: a liveness patch that changes nothing here re-renders nothing.
  const commands = useLive((s) => Object.entries(s).map(([id, l]) => (l.finished ? `${id}:${l.finished.finishedAt}` : '')).join('|'))
  const finished = useActivity((s) => s.finished)
  const since = useActivity((s) => s.since)
  return useMemo(
    () => deriveActivity({ tabs: tabsInput(), threads: JSON.parse(threads), finished: [...finished, ...commandEvents()], since, now: Date.now() }, (ms) => elapsed(ms)),
    // The inputs are read through getState(); these are what change them.
    [threads, tabs, workspaces, sessions, quick, detecting, commands, finished, since] // eslint-disable-line react-hooks/exhaustive-deps
  )
}

/** Per tab: an unseen answer and a watch change, for the tab glyphs. */
export function useUnseen(tabId: string): { answered: boolean; watch: boolean } {
  return useActivity(useShallow((s) => ({ answered: s.finished.some((e) => e.kind === 'answer' && e.tabId === tabId && !e.failed), watch: s.finished.some((e) => e.kind === 'watch' && e.tabId === tabId) })))
}

// ------------------------------------------------------------------ wiring

/** The tab is on screen with its assistant panel open: an answer there is seen as it arrives. */
const answerSeen = (tabId: string): boolean => {
  const ui = useUi.getState()
  return ui.activeTabId === tabId && ui.aiOpen
}

let wired = false
/** Feed the list from the live stores. Once per window. */
export function wireActivity(): void {
  if (wired) return
  wired = true

  // First-seen stamps for needs-you and working rows (the threads carry no times).
  const stamp = () => {
    const tabs = tabsInput()
    const threads: Record<string, ActivityThread> = JSON.parse(threadsKey(useAi.getState().byTab))
    const ids = [...needIds({ tabs, threads }), ...tabs.filter((t) => threads[t.tabId]?.working).map((t) => `working:${t.tabId}`)]
    const prev = useActivity.getState().since
    const now = Date.now()
    const next: Record<string, number> = {}
    for (const id of ids) next[id] = prev[id] ?? now
    if (ids.length !== Object.keys(prev).length || ids.some((id) => prev[id] === undefined)) useActivity.setState({ since: next })
  }
  stamp()
  useUi.subscribe((s, p) => {
    if (s.tabs !== p.tabs || s.sessions !== p.sessions || s.quick !== p.quick) stamp()
  })
  useDetect.subscribe(stamp)

  // The assistant: an answer that lands while nobody looks is a finished row.
  useAi.subscribe((s, p) => {
    if (threadsKey(s.byTab) !== threadsKey(p.byTab)) stamp()
    for (const [tabId, t] of Object.entries(s.byTab)) {
      const before = p.byTab[tabId]
      if (!before?.runId || t.runId) continue
      const failed = !t.lastRun && t.entries.at(-1)?.kind === 'error'
      if (!answerSeen(tabId)) noteFinished({ kind: 'answer', tabId, ...(failed ? { failed } : {}) })
    }
  })

  // A fleet run that ends with its view closed.
  useFleet.subscribe((s, p) => {
    const wasLive = p.status === 'running' || p.status === 'starting'
    const ended = s.status === 'done' || s.status === 'error' || s.status === 'cancelled'
    if (wasLive && ended && !s.open) noteFinished({ kind: 'fleet', summary: fleetSummary(s, s.endedAt ?? Date.now()) })
    if (s.open && !p.open) clearFinished((e) => e.kind === 'fleet')
  })

  // Seen: the tab comes up (and, for an answer, its panel is open); the device panel shows the watch.
  useUi.subscribe((s, p) => {
    if (s.activeTabId === p.activeTabId && s.aiOpen === p.aiOpen) return
    const id = s.activeTabId
    if (!id) return
    clearFinished((e) => e.tabId === id && (e.kind === 'watch' || e.kind === 'command' || (e.kind === 'answer' && s.aiOpen)))
  })
  setWatchChangeListener(noteWatchChange)
  useDevice.subscribe((s, p) => {
    if (s.open && s.view === 'watch' && (!p.open || p.view !== 'watch')) {
      const id = activeTab(useUi.getState())?.tabId
      if (id) clearFinished((e) => e.kind === 'watch' && e.tabId === id)
    }
  })
}

/** A watch read changed lines (device/store.ts). Seen at once when the panel shows that watch. */
export function noteWatchChange(tabId: string): void {
  const d = useDevice.getState()
  if (d.open && d.view === 'watch' && useUi.getState().activeTabId === tabId) return
  noteFinished({ kind: 'watch', tabId })
}
