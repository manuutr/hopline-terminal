import { create } from 'zustand'
import type { PasteProgress, SessionVitals } from '@shared/types'
import type { IMarker, Terminal } from '@xterm/xterm'
import { countChunk, newCounters, type OutputCounters } from '../../lib/catchup'
import { pushSample } from '../../lib/rtt-history'

interface SessionSignal {
  vitals?: SessionVitals
  alert?: { count: number; marker: IMarker; label: string }
  /** The last 60 device echo round trips (ms), oldest first. */
  rtt?: number[]
  /** A paced paste being sent (connection strip: progress and Cancel); absent when none runs. */
  paste?: PasteProgress
}
export const useSignals = create<Record<string, SessionSignal>>(() => ({}))

/** Lines and syslog by severity received per tab (catch-up row). Plain counters: no store writes per chunk. */
export const outputCounters = new Map<string, OutputCounters>()

/** Vitals arrive with every rx/tx stamp: apply the newest per tab once per frame, never per chunk. */
const pendingVitals = new Map<string, SessionVitals>()
let vitalsFrame = 0
function flushVitals() {
  vitalsFrame = 0
  const batch = [...pendingVitals]
  pendingVitals.clear()
  useSignals.setState((s) => {
    const next: Record<string, SessionSignal> = {}
    for (const [id, vitals] of batch) {
      const prev = s[id]
      const sampled = vitals.echoRtt !== undefined && vitals.sampledAt !== undefined && vitals.sampledAt !== prev?.vitals?.sampledAt
      next[id] = { ...prev, vitals, ...(sampled ? { rtt: pushSample(prev?.rtt, vitals.echoRtt!) } : {}) }
    }
    return next
  })
}
/** Session vitals and paced-paste progress, per tab. */
export function wireVitals() {
  const offVitals = window.hopline.term.onVitals((id, vitals) => {
    pendingVitals.set(id, vitals)
    if (!vitalsFrame) vitalsFrame = requestAnimationFrame(flushVitals)
  })
  // One message per line sent: few enough to set the store directly.
  const offPaste = window.hopline.term.onPaste((id, p) =>
    useSignals.setState((s) => (p.done ? { [id]: { ...s[id], paste: undefined } } : { [id]: { ...s[id], paste: p } }))
  )
  return () => {
    offVitals()
    offPaste()
  }
}

export function dropSignals(id: string) {
  useSignals.setState((s) => {
    const { [id]: closed, ...remaining } = s
    closed?.alert?.marker.dispose()
    return remaining
  }, true)
  pendingVitals.delete(id)
  outputCounters.delete(id)
}

const urgent = /%[A-Z][A-Z0-9_]*(?:-[A-Z][A-Z0-9_]*)?-[0-3]-[A-Z0-9_]+/

/** Write through xterm so the marker follows scrollback trimming, wraps and reflow. */
export function writeWithAlerts(term: Terminal, id: string, data: string) {
  let counters = outputCounters.get(id)
  if (!counters) outputCounters.set(id, (counters = newCounters()))
  countChunk(counters, data)
  if (!urgent.test(data)) return term.write(data)
  let start = 0
  for (const match of data.matchAll(new RegExp(urgent.source, 'g'))) {
    if (match.index < start) continue
    const newline = data.indexOf('\n', match.index)
    const end = newline < 0 ? data.length : newline + 1
    term.write(data.slice(start, end), () => {
      if (term.buffer.active.type !== 'normal' || !term.element?.isConnected) return
      const marker = term.registerMarker(newline < 0 ? 0 : -1)
      if (!marker) return
      const decoration = term.registerDecoration({ marker, width: term.cols, layer: 'top' })
      decoration?.onRender((el) => el.classList.add('syslog-sweep'))
      const previous = useSignals.getState()[id]?.alert
      useSignals.setState((s) => ({ [id]: { ...s[id], alert: { marker, count: (previous?.count ?? 0) + 1, label: match[0] } } }))
      // Retain only the newest jump target and its decoration.
      previous?.marker.dispose()
    })
    start = end
  }
  if (start < data.length) term.write(data.slice(start))
}

export function elapsed(ms: number) {
  const sec = Math.max(0, Math.floor(ms / 1000))
  return sec < 60 ? sec + 's' : sec < 3600 ? Math.floor(sec / 60) + 'm' : Math.floor(sec / 3600) + 'h ' + Math.floor(sec % 3600 / 60) + 'm'
}
