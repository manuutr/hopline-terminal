/**
 * Desktop notifications: only a few things are worth interrupting someone in another window for.
 *
 * - An approval is waiting (the assistant proposed a change and stopped).
 * - A session dropped without the user closing it.
 * - Opt-in, off by default: a long assistant run (30 s or more) or a fleet run finished.
 *
 * Each kind has its own switch in Settings → Notifications, and every one is shown only while no
 * Netaira window has focus (in the window, the approval card, the tab glyph and the activity list
 * already say it). The text is the session name and a count or a verb, never device output or a
 * model's answer. Clicking one only brings the owning window forward and goes to the tab (or the
 * fleet view); it never approves, rejects or reconnects anything.
 *
 * In e2e (dev builds), notifications are recorded instead of shown, so a test run never puts
 * anything on the user's desktop.
 */
import { elapsed } from '@shared/time'
import type { RevealTarget, Settings } from '@shared/types'

export interface DesktopNote {
  kind: 'approval' | 'disconnect' | 'finished'
  title: string
  body: string
}

export interface NotifierDeps {
  settings: () => Pick<Settings, 'notifyApprovals' | 'notifyDisconnects' | 'notifyFinished'>
  /** True while a Netaira window has focus. */
  focused: () => boolean
  /** Show a notification; `onClick` brings the window forward. */
  show: (n: DesktopNote, onClick: () => void) => void
  /** Bring the window that owns `target` forward and go there (from a click). */
  reveal: (target: RevealTarget) => void
  now?: () => number
  /** An assistant run shorter than this finishes quietly (default 30 s). */
  finishedAfterMs?: number
}

/** One disconnect notice per session per minute: a flapping link must not flood the desktop. */
const DISCONNECT_QUIET_MS = 60_000
/** An assistant run must take this long before its end is worth a notification. */
export const FINISHED_AFTER_MS = 30_000

export class Notifier {
  private lastDrop = new Map<string, number>()
  private seen = new Set<string>()

  constructor(private readonly d: NotifierDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now()
  }

  /** The assistant is waiting for a decision on `proposalId` in `sessionName` (tab `tabId`). */
  approval(proposalId: string, sessionName: string, lines: number, disruptive: boolean, tabId?: string): boolean {
    if (!this.d.settings().notifyApprovals || this.d.focused() || this.seen.has(proposalId)) return false
    this.seen.add(proposalId)
    if (this.seen.size > 500) this.seen = new Set([...this.seen].slice(-100))
    const what = disruptive ? 'A disruptive change' : lines === 1 ? 'A change of 1 line' : `A change of ${lines} lines`
    this.d.show({ kind: 'approval', title: `Approval waiting · ${sessionName}`, body: `${what} waits for your approval in Netaira.` }, () => this.d.reveal({ what: 'approval', ...(tabId ? { tabId } : {}) }))
    return true
  }

  /** `sessionName` dropped on its own (not closed by the user, not a logout). */
  disconnect(sessionId: string, sessionName: string, detail: string | undefined, reconnecting: boolean, tabId?: string): boolean {
    if (!this.d.settings().notifyDisconnects || this.d.focused()) return false
    const t = this.now()
    const last = this.lastDrop.get(sessionId)
    if (last !== undefined && t - last < DISCONNECT_QUIET_MS) return false
    this.lastDrop.set(sessionId, t)
    const why = detail?.replace(/;\s*retry in \d+s$/, '').trim()
    this.d.show(
      { kind: 'disconnect', title: `Disconnected · ${sessionName}`, body: `${why ? `${why}. ` : ''}${reconnecting ? 'Reconnecting…' : 'Press Enter in the tab to reconnect.'}` },
      () => this.d.reveal({ what: 'disconnect', ...(tabId ? { tabId } : {}) })
    )
    return true
  }

  /** An assistant run in `sessionName` ended after `ms` (opt-in; quiet under 30 s). */
  answered(tabId: string, sessionName: string, ms: number, failed: boolean): boolean {
    if (!this.d.settings().notifyFinished || this.d.focused() || ms < (this.d.finishedAfterMs ?? FINISHED_AFTER_MS)) return false
    const took = elapsed(ms, { whole: true })
    this.d.show(
      failed
        ? { kind: 'finished', title: `Assistant stopped · ${sessionName}`, body: `The run ended with an error after ${took}.` }
        : { kind: 'finished', title: `Assistant answered · ${sessionName}`, body: `Answered after ${took}.` },
      () => this.d.reveal({ what: 'answer', tabId })
    )
    return true
  }

  /** A fleet run over `devices` devices ended (opt-in). */
  fleetDone(devices: number, ms: number, status: 'done' | 'cancelled' | 'error'): boolean {
    if (!this.d.settings().notifyFinished || this.d.focused()) return false
    const verb = status === 'done' ? 'finished' : status === 'cancelled' ? 'stopped' : 'failed'
    this.d.show({ kind: 'finished', title: `Fleet run ${verb}`, body: `${devices} device${devices === 1 ? '' : 's'} · ${elapsed(ms, { whole: true })}` }, () => this.d.reveal({ what: 'fleet' }))
    return true
  }
}
