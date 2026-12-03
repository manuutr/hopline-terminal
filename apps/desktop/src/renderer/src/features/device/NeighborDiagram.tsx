import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { NeighborLink, NeighborView } from '@shared/device-reads'
import { focusOrOpen } from '../../lib/connect'
import { sessionById, useUi } from '../../store'
import { canvasMeasure, CONNECT, diagramWidths, fitDetail, fitName, fitText, INSET, type Measure } from './fit'

/**
 * The CDP/LLDP links of the device on screen, drawn like a patch panel: this device on the left,
 * one straight line per cable with the local port at its left end and the neighbour's port at its
 * right end, and the neighbours on the right (several cables to one neighbour share its box). One
 * hop, read just now: a picture of this device's cabling, not a map of the network.
 */

const ROW = 44
const GROUP_GAP = 8
const PAD = 4
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

interface Group {
  name: string
  links: NeighborLink[]
  /** First row of the group. */
  row: number
  top: number
}

function layout(links: NeighborLink[]): { groups: Group[]; height: number } {
  const byName = new Map<string, NeighborLink[]>()
  for (const l of links) byName.set(l.name, [...(byName.get(l.name) ?? []), l])
  const groups: Group[] = []
  let row = 0
  let y = PAD
  for (const [name, ls] of byName) {
    groups.push({ name, links: ls, row, top: y })
    row += ls.length
    y += ls.length * ROW + GROUP_GAP
  }
  return { groups, height: y - GROUP_GAP + PAD }
}

export function NeighborDiagram({ v }: { v: NeighborView }): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(320)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => setWidth(Math.max(220, Math.floor(el.clientWidth)))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // Labels are measured in the faces they are drawn in, again once the web fonts have loaded.
  const [fontsReady, setFontsReady] = useState(0)
  useEffect(() => {
    let live = true
    void document.fonts?.ready.then(() => live && setFontsReady((n) => n + 1))
    return () => {
      live = false
    }
  }, [])
  const svg = useRef<SVGSVGElement>(null)
  const [svgEl, setSvgEl] = useState<SVGSVGElement | null>(null)
  useLayoutEffect(() => setSvgEl(svg.current), [])
  const measure = useMemo(() => canvasMeasure(svgEl), [fontsReady, svgEl])
  const { groups, height } = layout(v.links)
  const device = v.device || 'this device'
  // The local port sits above its line and the neighbour's port below it, so each may use the whole line.
  const { devW, nbW, label } = diagramWidths(width, device, v.links, measure)
  const nbX = width - nbW
  const devName = fitName(device, devW - 2 * INSET, measure)
  return (
    <div ref={box} className="w-full">
      <svg ref={svg} role="group" aria-label={`Diagram of the links of ${device}`} width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block font-mono text-2xs">
        {/* This device: one tall box beside all its cables. */}
        <rect x={0.5} y={PAD + 0.5} width={devW - 1} height={height - 2 * PAD - 1} rx={5} fill="var(--c-raised)" stroke="var(--c-accent)" strokeOpacity={0.6} />
        <text x={INSET} y={PAD + 17} fill="var(--c-fg)" fontSize={11.5}>{devName}{devName !== device && <title>{device}</title>}</text>
        <text x={8} y={PAD + 31} fill="var(--c-fg-subtle)" fontFamily="var(--font-sans)">{v.links.length} link{v.links.length === 1 ? '' : 's'}</text>
        {groups.map((g) => (
          <g key={g.name}>
            {g.links.map((l, i) => {
              const y = g.top + i * ROW + ROW / 2
              return (
                <g key={i} aria-hidden>
                  <title>{`${l.localPort ?? 'unknown port'} → ${l.name}${l.remotePort ? ` ${l.remotePort}` : ''} (${l.via.join(' + ')})`}</title>
                  <line x1={devW} x2={nbX} y1={y} y2={y} stroke="var(--c-line-strong)" strokeWidth={1.25} />
                  <circle cx={devW} cy={y} r={2.25} fill="var(--c-accent)" />
                  <circle cx={nbX} cy={y} r={2.25} fill="var(--c-fg-subtle)" />
                  <text x={devW + 7} y={y - 5} fill="var(--c-fg-muted)">{fitText(l.localPort ?? '—', label, measure, 'port')}</text>
                  <text x={nbX - 7} y={y + 13} textAnchor="end" fill="var(--c-fg-subtle)">{fitText(l.remotePort ?? '', label, measure, 'port')}</text>
                </g>
              )
            })}
            <Neighbor g={g} x={nbX} w={nbW} measure={measure} />
          </g>
        ))}
      </svg>
    </div>
  )
}

function Neighbor({ g, x, w, measure }: { g: Group; x: number; w: number; measure: Measure }) {
  const first = g.links[0]!
  const ref = first.session
  const session = useUi((s) => (ref ? sessionById(s, ref.id) : undefined))
  const h = g.links.length * ROW - 8
  const y = g.top + 4
  const detail = [first.platform, first.ip].filter(Boolean).join(' · ')
  const ports = g.links.map((l) => `${l.localPort ?? 'unknown port'} to ${l.remotePort ?? 'unknown port'}`).join(', ')
  const connect = () => session && focusOrOpen(session)
  // The trailing spaces keep the texts apart in the box's text content (the label-in-name check reads it).
  const body = (
    <>
      <rect x={x + 0.5} y={y + 0.5} width={w - 1} height={h - 1} rx={5} fill="var(--c-raised)" stroke={session ? 'var(--c-accent)' : 'var(--c-line-strong)'} strokeOpacity={session ? 0.6 : 1} className="transition-[fill] group-hover/nb:fill-[var(--c-hover)] group-focus-visible/nb:stroke-[var(--c-ring)]" />
      <text x={x + INSET} y={y + 15} fill={session ? 'var(--c-fg)' : 'var(--c-fg-muted)'} fontSize={11.5}>{fitName(g.name, w - 2 * INSET, measure)} </text>
      {detail && <text x={x + INSET} y={y + 29} fill="var(--c-fg-subtle)" fontFamily="var(--font-ui)">{fitDetail(first.platform, first.ip, w - 2 * INSET - (session ? CONNECT : 0), measure)} </text>}
      {session && <text x={x + w - INSET} y={y + 29} textAnchor="end" fill="var(--c-accent)" fontFamily="var(--font-ui)">Connect</text>}
      {/* Hover text for the others; a saved neighbour's button name already says all of it (and axe reads <title> as content). */}
      {!session && <title>{[g.name, detail, 'Not a saved session'].filter(Boolean).join('\n')}</title>}
    </>
  )
  if (!session) return <g role="img" aria-label={`${g.name}, ${ports}, not saved`}>{body}</g>
  return (
    <g
      role="button"
      tabIndex={0}
      // Starts with the box's visible text (name, platform and address, "Connect"): WCAG 2.5.3, label in name.
      aria-label={`${[g.name, detail, 'Connect'].filter(Boolean).join(' ')} (saved as ${session.name}; ${ports})`}
      className="group/nb cursor-pointer outline-none"
      onClick={connect}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        connect()
      }}
    >
      {body}
    </g>
  )
}
