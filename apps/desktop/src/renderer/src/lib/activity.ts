/**
 * The "Needs you" activity list (status bar item, its popover, Mod+P and `activity.next`), derived
 * from what this window already knows. Nothing here is stored, sent or shared with other windows:
 * the list is rebuilt from live renderer state, and a finished row lives until it is seen.
 *
 * Rows carry a session name, a fixed verb and a time. Never device output, a command's output or a
 * model's text: the list says where to look, the tab says what happened.
 *
 * Pure functions (no React, no stores), so they are unit tested.
 */

export type NeedKind = 'approval' | 'confirm' | 'auth' | 'unknown'
export type FinishedKind = 'answer' | 'fleet' | 'command' | 'watch'
export type ActivityKind = NeedKind | FinishedKind | 'working'
export type ActivityGroup = 'needs' | 'working' | 'finished'

export interface ActivityItem {
  /** Stable for as long as the condition holds: `approval:<tabId>`, `answer:<tabId>`, `fleet`. */
  id: string
  group: ActivityGroup
  kind: ActivityKind
  /** The tab it jumps to; none for a fleet run. */
  tabId?: string
  /** What to focus there: the proposal card for an approval or a confirm. */
  targetId?: string
  /** The session name (or "Fleet run"). */
  name: string
  /** A fixed phrase: "waits for your approval", "answered", "finished · 5 devices". */
  verb: string
  /** When it started needing you, or when it finished (ms). */
  at: number
}

/** One open terminal, as the list sees it. */
export interface ActivityTab {
  tabId: string
  name: string
  state: 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'down'
  detail?: string
  /** Auto-detect could not identify the device: the AI is blocked on it. */
  platformUnknown?: boolean
}

/** The assistant's state in one tab. */
export interface ActivityThread {
  /** The id of a proposal waiting for Approve or Reject. */
  approval?: string
  /** The id of an applied change waiting for Confirm or Roll back. */
  confirm?: string
  /** A run is in progress. */
  working?: boolean
}

/** Something that finished while nobody was looking. */
export interface FinishedEvent {
  kind: FinishedKind
  tabId?: string
  at: number
  /** answer: the run ended with an error. */
  failed?: boolean
  /** command: how long it ran. */
  ms?: number
  /** fleet: the run's own one-line summary ("Finished · 5 devices · 2m 10s"). */
  summary?: string
}

export interface ActivityInput {
  /** In tab-strip order: the list keeps it, so "next" walks the tabs left to right. */
  tabs: ActivityTab[]
  threads: Record<string, ActivityThread | undefined>
  finished: FinishedEvent[]
  /** When each needs-you row was first seen (by id); rows without a stamp use `now`. */
  since: Record<string, number>
  now: number
}

export interface Activity {
  needs: ActivityItem[]
  working: ActivityItem[]
  finished: ActivityItem[]
}

export const finishedId = (e: Pick<FinishedEvent, 'kind' | 'tabId'>): string => (e.tabId ? `${e.kind}:${e.tabId}` : e.kind)

const NEED_VERB: Record<NeedKind, string> = {
  approval: 'waits for your approval',
  confirm: 'waits for confirm or roll back',
  auth: 'authentication failed',
  unknown: 'platform unknown'
}

const authFailed = (t: ActivityTab) => t.state === 'down' && /authentication/i.test(t.detail ?? '')

/** The ids of every needs-you row the input holds (the store stamps first-seen times with these). */
export function needIds(input: Pick<ActivityInput, 'tabs' | 'threads'>): string[] {
  const out: string[] = []
  for (const t of input.tabs) {
    const th = input.threads[t.tabId]
    if (th?.approval) out.push(`approval:${t.tabId}`)
    if (th?.confirm) out.push(`confirm:${t.tabId}`)
    if (authFailed(t)) out.push(`auth:${t.tabId}`)
    if (t.platformUnknown && t.state === 'connected') out.push(`unknown:${t.tabId}`)
  }
  return out
}

function finishedVerb(e: FinishedEvent, fmt: (ms: number) => string): string {
  switch (e.kind) {
    case 'answer':
      return e.failed ? 'assistant stopped' : 'assistant answered'
    case 'fleet':
      return (e.summary ?? 'Finished').replace(/^\w/, (c) => c.toLowerCase())
    case 'command':
      return e.ms !== undefined ? `command finished · ${fmt(e.ms)}` : 'command finished'
    case 'watch':
      return 'watch output changed'
  }
}

/**
 * Build the three groups. Needs-you rows come first in tab order, an approval before a confirm
 * before a failure; working rows in tab order; finished rows newest first. A finished row for a
 * tab that is gone is dropped (the fleet row has no tab).
 */
export function deriveActivity(input: ActivityInput, fmt: (ms: number) => string = (ms) => `${Math.round(ms / 1000)}s`): Activity {
  const byId = new Map(input.tabs.map((t) => [t.tabId, t]))
  const at = (id: string) => input.since[id] ?? input.now
  const needs: ActivityItem[] = []
  const working: ActivityItem[] = []
  const rank: Record<NeedKind, number> = { approval: 0, confirm: 1, auth: 2, unknown: 3 }
  const need = (kind: NeedKind, t: ActivityTab, targetId?: string) => {
    const id = `${kind}:${t.tabId}`
    needs.push({ id, group: 'needs', kind, tabId: t.tabId, ...(targetId ? { targetId } : {}), name: t.name, verb: NEED_VERB[kind], at: at(id) })
  }
  for (const t of input.tabs) {
    const th = input.threads[t.tabId]
    if (th?.approval) need('approval', t, th.approval)
    if (th?.confirm) need('confirm', t, th.confirm)
    if (authFailed(t)) need('auth', t)
    if (t.platformUnknown && t.state === 'connected') need('unknown', t)
    if (th?.working && !th.approval) working.push({ id: `working:${t.tabId}`, group: 'working', kind: 'working', tabId: t.tabId, name: t.name, verb: 'assistant working', at: at(`working:${t.tabId}`) })
  }
  // Safety first: every approval in the window before any other kind, then tab order.
  const order = new Map(input.tabs.map((t, i) => [t.tabId, i]))
  needs.sort((a, b) => rank[a.kind as NeedKind] - rank[b.kind as NeedKind] || (order.get(a.tabId!) ?? 0) - (order.get(b.tabId!) ?? 0))
  const finished = input.finished
    .filter((e) => !e.tabId || byId.has(e.tabId))
    .map((e): ActivityItem => ({ id: finishedId(e), group: 'finished', kind: e.kind, ...(e.tabId ? { tabId: e.tabId } : {}), name: e.tabId ? byId.get(e.tabId)!.name : 'Fleet run', verb: finishedVerb(e, fmt), at: e.at }))
    .sort((a, b) => b.at - a.at)
  return { needs, working, finished }
}

/** The status bar's words: "1 needs you · 2 working · 3 finished". Empty when there is nothing. */
export function activitySummary(a: Activity): string {
  return [a.needs.length && `${a.needs.length} needs you`, a.working.length && `${a.working.length} working`, a.finished.length && `${a.finished.length} finished`].filter(Boolean).join(' · ')
}

/**
 * `activity.next`: the needs-you row after the one on the focused tab, wrapping; the first row when
 * the focused tab has none. Undefined when nothing needs you.
 */
export function nextNeed(needs: ActivityItem[], activeTabId: string | null): ActivityItem | undefined {
  if (!needs.length) return undefined
  const here = needs.findIndex((n) => n.tabId === activeTabId)
  if (here < 0) return needs[0]
  // Several rows on the focused tab: skip past all of them.
  for (let i = 1; i <= needs.length; i++) {
    const n = needs[(here + i) % needs.length]!
    if (n.tabId !== activeTabId) return n
  }
  return needs[here]
}
