/**
 * Fitting the neighbour diagram's labels to their boxes by their real drawn width (not an assumed
 * character advance): the names and ports are drawn in the mono face, the details in the UI face,
 * and each face's advance differs per OS. Pure apart from `canvasMeasure`; unit-tested with a fake.
 */

import type { NeighborLink } from '@shared/device-reads'

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** The three label styles of the diagram. */
export type LabelFont = 'name' | 'port' | 'detail'

/** The drawn width of a text in one of the label styles, in CSS pixels. */
export type Measure = (text: string, font: LabelFont) => number

const ELLIPSIS = '…'

/** The longest start of `s` that fits in `px` with an ellipsis, or `s` itself when it fits. */
export function fitText(s: string, px: number, measure: Measure, font: LabelFont): string {
  if (measure(s, font) <= px) return s
  if (measure(ELLIPSIS, font) > px) return ''
  let lo = 0
  let hi = s.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (measure(s.slice(0, mid).trimEnd() + ELLIPSIS, font) <= px) lo = mid
    else hi = mid - 1
  }
  return lo ? s.slice(0, lo).trimEnd() + ELLIPSIS : ''
}

const IP = /^(?:\d{1,3}\.){3}\d{1,3}$|:/

/**
 * A neighbour's name in its box: whole when it fits; else a fully qualified name loses its domain
 * ("edge-r1.lab.example.net" → "edge-r1"), the part an engineer recognises; else it is cut at the end.
 */
export function fitName(name: string, px: number, measure: Measure): string {
  if (measure(name, 'name') <= px) return name
  const dot = name.indexOf('.')
  if (dot > 0 && !IP.test(name)) {
    const host = name.slice(0, dot)
    if (measure(host, 'name') <= px) return host
    return fitText(host, px, measure, 'name')
  }
  return fitText(name, px, measure, 'name')
}

/** "ISR4431/K9 · 10.0.0.1": the platform gives way first, so the address stays readable. */
export function fitDetail(platform: string | undefined, ip: string | undefined, px: number, measure: Measure): string {
  const both = [platform, ip].filter(Boolean).join(' · ')
  if (!both || measure(both, 'detail') <= px) return both
  if (ip && platform && measure(ip, 'detail') <= px) return ip
  return fitText(ip ?? both, px, measure, 'detail')
}

/**
 * Fonts of the label styles, read from the drawing itself: the diagram's SVG carries the data
 * (mono) face, the page body the UI face, so the measure always matches what is drawn.
 */
function fontOf(font: LabelFont, svg: Element | null): string {
  const data = svg ? getComputedStyle(svg).fontFamily : 'monospace'
  const ui = typeof document !== 'undefined' && document.body ? getComputedStyle(document.body).fontFamily : 'sans-serif'
  return font === 'name' ? `11.5px ${data}` : font === 'port' ? `11px ${data}` : `11px ${ui}`
}

/** Canvas text metrics, cached per text and style. Falls back to an average advance without a canvas. */
export function canvasMeasure(svg: Element | null): Measure {
  const ctx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null
  const fonts = { name: fontOf('name', svg), port: fontOf('port', svg), detail: fontOf('detail', svg) }
  const cache = new Map<string, number>()
  return (text, font) => {
    const key = font + '\0' + text
    let w = cache.get(key)
    if (w === undefined) {
      if (ctx) {
        ctx.font = fonts[font]
        w = ctx.measureText(text).width
      } else w = text.length * (font === 'detail' ? 6.2 : font === 'name' ? 6.9 : 6.6)
      if (cache.size > 2000) cache.clear()
      cache.set(key, w)
    }
    return w
  }
}

/** Inner padding of a box, and the room "Connect" takes in a saved neighbour's box. */
export const INSET = 8
export const CONNECT = 52
/** Cables keep at least this much room, so a short port name is never cut for a long box. */
const MIN_CABLE = 84


/**
 * Box widths from the measured labels (G-diagram): the neighbour column is as wide as its longest
 * name or detail needs, up to what leaves the cables room for their longest port names; this
 * device's box is as wide as its name, up to a quarter of the width. Whatever still does not fit is
 * shortened sensibly (fitName, fitDetail) and shown whole in the tooltip.
 */
export function diagramWidths(width: number, device: string, links: NeighborLink[], measure: Measure): { devW: number; nbW: number; label: number } {
  const devW = clamp(Math.ceil(measure(device, 'name')) + 2 * INSET, 60, Math.max(60, Math.floor(width * 0.25)))
  const port = Math.max(0, ...links.map((l) => Math.max(measure(l.localPort ?? '—', 'port'), measure(l.remotePort ?? '', 'port'))))
  const cable = Math.max(MIN_CABLE, Math.ceil(port) + 14)
  const want = Math.max(
    110,
    ...links.map((l) => Math.ceil(Math.max(measure(l.name, 'name'), measure([l.platform, l.ip].filter(Boolean).join(' · '), 'detail') + (l.session ? CONNECT : 0))) + 2 * INSET)
  )
  const nbW = Math.max(72, Math.min(want, width - devW - cable, 320))
  return { devW, nbW, label: width - nbW - devW - 14 }
}

