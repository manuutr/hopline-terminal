import { RefreshCw, X } from 'lucide-react'
import type { ChangeReport, CheckDiff, NeighborLink, NeighborView } from '@shared/device-reads'
import { Badge, Button, PanelHeader, Segmented, Tooltip, cn } from '../../design'
import { focusOrOpen } from '../../lib/connect'
import { activeTab, sessionById, useUi } from '../../store'
import { closeDevice, compareNow, discardBefore, loadNeighbors, loadPlan, stopRead, takeBefore, toggleCheck, useDevice, type DeviceView } from './store'

const VIEWS = [
  { value: 'neighbors', label: 'Neighbors' },
  { value: 'check', label: 'Change check' }
] as const

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })

/**
 * Live reads of the focused tab's device, docked beside the terminal: its CDP/LLDP links, and a
 * before/after check for a change typed by hand. Everything shown was read just now through the
 * guard; nothing is saved.
 */
export function DevicePanel(): React.JSX.Element {
  const view = useDevice((s) => s.view)
  const tab = useUi(activeTab)
  const session = useUi((s) => sessionById(s, tab?.sessionId))
  const connected = tab?.state === 'connected'
  const setView = (v: DeviceView) => {
    useDevice.setState({ view: v })
    if (tab && connected) {
      const s = useDevice.getState()
      if (v === 'neighbors' && !s.neighbors[tab.tabId]) void loadNeighbors(tab.tabId)
      if (v === 'check' && !s.plans[tab.tabId]) void loadPlan(tab.tabId)
    }
  }
  return (
    <aside role="region" aria-label="Device" data-device-panel className="flex h-full min-w-0 flex-col bg-surface">
      <PanelHeader title={session ? <span>Device · <span className="font-mono text-fg">{session.name}</span></span> : 'Device'}>
        <Tooltip label="Close the device panel">
          <Button variant="ghost" size="icon-sm" aria-label="Close the device panel" onClick={closeDevice}><X /></Button>
        </Tooltip>
      </PanelHeader>
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <Segmented label="Device view" size="sm" value={view} onChange={setView} items={VIEWS} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2 text-sm">
        {!tab || !connected ? (
          <p className="text-fg-muted">Connect to a device to read its neighbors and check a change.</p>
        ) : view === 'neighbors' ? (
          <Neighbors tabId={tab.tabId} />
        ) : (
          <ChangeCheck tabId={tab.tabId} />
        )}
      </div>
    </aside>
  )
}

function Status({ tabId }: { tabId: string }) {
  const busy = useDevice((s) => (s.busy?.tabId === tabId ? s.busy.what : ''))
  const error = useDevice((s) => s.errors[tabId])
  return (
    <>
      <div className={cn('flex items-center gap-2', !busy && 'sr-only')}>
        <div role="status" className="min-w-0 flex-1 text-xs text-fg-muted">{busy}</div>
        {busy && <Button size="sm" variant="ghost" onClick={() => stopRead(tabId)}>Stop</Button>}
      </div>
      {error && <div role="alert" className="whitespace-pre-wrap break-words rounded-md bg-danger-soft px-2.5 py-1.5 text-xs text-danger">{error}</div>}
    </>
  )
}

// ------------------------------------------------------------------ neighbors

function Neighbors({ tabId }: { tabId: string }) {
  const v = useDevice((s) => s.neighbors[tabId])
  const busy = useDevice((s) => !!s.busy)
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-xs text-fg-subtle">{v ? `Read at ${time(v.at)} · CDP and LLDP` : 'CDP and LLDP, read from this device'}</span>
        <Button size="sm" disabled={busy} onClick={() => void loadNeighbors(tabId)}><RefreshCw /> {v ? 'Refresh' : 'Read'}</Button>
      </div>
      <Status tabId={tabId} />
      {v && <NeighborList v={v} />}
    </div>
  )
}

function NeighborList({ v }: { v: NeighborView }) {
  if (!v.supported) return <p className="text-fg-muted">Hopline has no neighbor commands for this platform ({v.platform || 'not set'}).</p>
  const failed = v.steps.filter((s) => s.status !== 'ok')
  return (
    <div className="space-y-2">
      {failed.map((s) => (
        <p key={s.command} className="text-xs text-warn"><span className="font-mono">{s.command}</span>: {s.reason || s.status}</p>
      ))}
      {!v.links.length ? (
        <p className="text-fg-muted">{failed.length === v.steps.length ? 'No neighbor table could be read.' : 'No CDP or LLDP neighbors.'}</p>
      ) : (
        <div>
          <div className="flex items-center gap-2 pb-1">
            <span className="size-2 rounded-sm bg-accent" aria-hidden />
            <span className="font-mono text-sm text-fg">{v.device || 'this device'}</span>
            <span className="text-xs text-fg-subtle">{v.links.length} link{v.links.length === 1 ? '' : 's'}</span>
          </div>
          <ul aria-label={`Links of ${v.device || 'this device'}`} className="ml-[3px] border-l border-line-strong">
            {v.links.map((l, i) => <LinkRow key={`${l.localPort ?? ''}-${l.name}-${i}`} l={l} />)}
          </ul>
        </div>
      )}
    </div>
  )
}

function LinkRow({ l }: { l: NeighborLink }) {
  const session = useUi((s) => (l.session ? sessionById(s, l.session.id) : undefined))
  const label = `${l.localPort ?? 'unknown port'} to ${l.name}${l.remotePort ? ` port ${l.remotePort}` : ''}`
  return (
    <li aria-label={label} className="group relative py-1.5 pl-3 before:absolute before:top-[15px] before:left-0 before:h-px before:w-2.5 before:bg-line-strong">
      <div className="flex min-w-0 items-center gap-2">
        <span className="max-w-[40%] shrink-0 truncate font-mono text-xs text-fg-muted" title={l.localPort}>{l.localPort ?? '—'}</span>
        <span className="h-px min-w-3 flex-1 bg-line-strong" aria-hidden />
        <span className={cn('min-w-0 truncate font-mono text-sm', session ? 'text-fg' : 'text-fg-muted')} title={l.name}>{l.name}</span>
      </div>
      <div className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-fg-subtle">
        <span className="min-w-0 flex-1 truncate" title={[l.remotePort, l.platform, l.ip, l.via.join(' + ')].filter(Boolean).join(' · ')}>
          {[l.remotePort && <span key="p" className="font-mono">{l.remotePort}</span>, l.platform, l.ip && <span key="ip" className="font-mono">{l.ip}</span>, l.via.join(' + ')]
            .filter(Boolean)
            .flatMap((x, i) => (i ? [' · ', x] : [x]))}
        </span>
        {session ? (
          <Tooltip label={`Open ${session.name} (matched by ${l.session!.by})`}>
            <Button size="sm" variant="ghost" className="-my-1 shrink-0" onClick={() => focusOrOpen(session)}>Connect</Button>
          </Tooltip>
        ) : (
          <span className="shrink-0">not saved</span>
        )}
      </div>
    </li>
  )
}

// ------------------------------------------------------------------ change check

function ChangeCheck({ tabId }: { tabId: string }) {
  const plan = useDevice((s) => s.plans[tabId])
  const report = useDevice((s) => s.reports[tabId])
  const busy = useDevice((s) => !!s.busy)
  const skip = useDevice((s) => s.skip)
  if (!plan) return <Status tabId={tabId} />
  if (!plan.checks.length) return <p className="text-fg-muted">Hopline has no change-check commands for this platform ({plan.platform || 'not set'}).</p>
  const before = plan.before
  return (
    <div className="space-y-3">
      <p className="text-xs text-fg-muted">
        {before ? 'Make your change in the terminal, then compare.' : 'Take a snapshot before you change this device, then compare after.'} Read-only commands, run on this tab and kept in memory until Hopline quits.
      </p>
      <ul aria-label="Checks" className="space-y-0.5">
        {plan.checks.map((c) => {
          const b = before?.checks.find((x) => x.id === c.id)
          // Before a snapshot, each check can be left out; after it, only the ones it took are listed.
          if (before && !b) return null
          const note = b ? (b.truncated ? 'too large' : b.status === 'ok' ? `${b.rows ?? '—'} rows` : b.status) : ''
          return (
            <li key={c.id} className="flex min-w-0 items-baseline gap-2 text-xs">
              {before ? (
                <span className="w-28 shrink-0 text-fg">{c.label}</span>
              ) : (
                <label className="flex w-28 shrink-0 items-center gap-1.5 text-fg">
                  <input type="checkbox" className="accent-[var(--c-accent)]" checked={!skip.includes(c.id)} disabled={busy} onChange={(e) => toggleCheck(c.id, e.target.checked)} />
                  {c.label}
                </label>
              )}
              <span className="min-w-0 flex-1 truncate font-mono text-fg-subtle" title={c.command}>{c.command}</span>
              {b && <span className={cn('shrink-0', b.status === 'ok' && !b.truncated ? 'text-fg-subtle' : 'text-warn')} title={b.truncated ? 'Larger than Hopline keeps (64 KB): it cannot be compared. Discard and leave it out.' : b.reason}>{note}</span>}
            </li>
          )
        })}
      </ul>
      {before && <p className="text-xs text-fg-subtle">Before: {time(before.at)} on <span className="font-mono">{before.device || 'this device'}</span></p>}
      <div className="flex flex-wrap gap-2">
        {before ? (
          <>
            <Button variant="primary" size="sm" disabled={busy} onClick={() => void compareNow(tabId)}>Compare now</Button>
            <Button size="sm" disabled={busy} onClick={() => void takeBefore(tabId)}>Retake before</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void discardBefore(tabId)}>Discard</Button>
          </>
        ) : (
          <Button variant="primary" size="sm" disabled={busy || plan.checks.every((c) => skip.includes(c.id))} onClick={() => void takeBefore(tabId)}>Take before snapshot</Button>
        )}
      </div>
      <Status tabId={tabId} />
      {report && <Report r={report} />}
    </div>
  )
}

const OUTCOME: Record<CheckDiff['outcome'], { text: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' }> = {
  same: { text: 'no change', tone: 'ok' },
  changed: { text: 'changed', tone: 'warn' },
  unreadable: { text: 'could not compare', tone: 'danger' },
  unavailable: { text: 'not available', tone: 'neutral' }
}

function Report({ r }: { r: ChangeReport }) {
  const differs = r.checks.some((c) => c.outcome === 'changed' || c.outcome === 'unreadable')
  return (
    <section aria-label="Change check result" className="space-y-3 border-t border-line pt-3">
      <div className="text-xs text-fg-subtle">
        After: {time(r.after.at)} · compared with {time(r.before.at)}
      </div>
      {differs ? (
        <ul aria-label="Findings" className="space-y-1">
          {r.headline.map((h, i) => <li key={i} className="break-words text-sm text-fg">{h}</li>)}
        </ul>
      ) : (
        <p className="text-sm text-ok">No change in the checks since the before snapshot.</p>
      )}
      <div className="space-y-2">
        {r.checks.map((c) => <CheckResult key={c.id} c={c} />)}
      </div>
    </section>
  )
}

function CheckResult({ c }: { c: CheckDiff }) {
  const o = OUTCOME[c.outcome]
  const detail = c.outcome === 'changed'
  return (
    <details open={detail} className="group rounded-md">
      <summary className="flex cursor-default list-none items-center gap-2 rounded px-1 py-0.5 hover:bg-hover">
        <span className="min-w-0 flex-1 truncate text-sm text-fg">{c.label}</span>
        <Badge tone={o.tone}>{o.text}</Badge>
      </summary>
      <div className="space-y-1 pt-1 pl-1 text-xs">
        <div className="truncate font-mono text-fg-subtle" title={c.command}>{c.command}{c.mode === 'text' && c.outcome !== 'unavailable' ? ' · compared as text' : ''}</div>
        {c.reason && <p className={cn('break-words', c.outcome === 'unreadable' ? 'text-danger' : 'text-fg-muted')}>{c.reason}</p>}
        {c.removed.map((row, i) => <DiffRow key={`r${i}`} op="del" text={rowText(row)} />)}
        {c.changed.map((x) => (
          <div key={x.key} className="font-mono">
            <span className="text-warn">~ </span><span className="text-fg">{x.key}</span>
            {x.changes.map((ch) => <div key={ch.column} className="pl-4 text-fg-muted">{ch.column.toLowerCase().replace(/_/g, ' ')}: <span className="text-danger">{ch.before || '(empty)'}</span> → <span className="text-ok">{ch.after || '(empty)'}</span></div>)}
          </div>
        ))}
        {c.added.map((row, i) => <DiffRow key={`a${i}`} op="add" text={rowText(row)} />)}
        {c.lines?.map((l, i) => <DiffRow key={`l${i}`} op={l.op} text={l.text} />)}
        {c.summary.filter((s) => s.includes('prefix count')).map((s) => <p key={s} className="text-fg-subtle">{s}</p>)}
      </div>
    </details>
  )
}

const rowText = (row: string[]) => row.filter((x) => x && x.trim()).join('  ')

function DiffRow({ op, text }: { op: 'add' | 'del'; text: string }) {
  return (
    <div className="truncate font-mono" title={text}>
      <span className={op === 'add' ? 'text-ok' : 'text-danger'}>{op === 'add' ? '+ ' : '− '}</span>
      <span className="text-fg-muted">{text}</span>
    </div>
  )
}
