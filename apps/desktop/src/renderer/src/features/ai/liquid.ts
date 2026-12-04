import { useEffect, type RefObject } from 'react'

/**
 * Liquid glass lens (docs/design/VISUAL-DIRECTION.md, "Liquid glass lens (1.8)"): the backdrop
 * under an AI glass surface is refracted only in a thin bezel along its rounded edge, the way a
 * thick slab of glass bends what is behind its rim, and the three colour channels bend by slightly
 * different amounts, so the rim shows a faint spectral fringe. The middle stays flat: terminal
 * text under the bar is never distorted, only softened.
 *
 * How: an SVG filter per surface, used as `backdrop-filter: url(#…)` (Chromium only, which is all
 * Electron needs). Its displacement map is drawn once per size on a canvas: red and green carry
 * the inward normal of the nearest edge scaled by a convex bevel profile, neutral grey elsewhere.
 * Nothing runs per frame; a resize redraws the map once it settles.
 */

/** Width of the refracting rim, px. Wider reads as thicker glass; past ~16 px it looks like a lens. */
export const BEZEL = 16
/** Largest inward shift at the very edge, px (feDisplacementMap's scale is twice this). */
export const SHIFT = 16
/** Extra bend for green and blue over red: the spectral fringe. Kept small: a hint, not a prism. */
const DISPERSION = [0, 0.06, 0.12] as const

const SVG_NS = 'http://www.w3.org/2000/svg'
let defs: SVGDefsElement | null = null
let seq = 0

function host(): SVGDefsElement {
  if (defs?.isConnected) return defs
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.style.position = 'absolute'
  svg.style.pointerEvents = 'none'
  defs = document.createElementNS(SVG_NS, 'defs')
  svg.appendChild(defs)
  document.body.appendChild(svg)
  return defs
}

/**
 * The bevel's bend at depth `d` px in from the edge, 0..1: full at the rim, easing to none by
 * BEZEL (smoothstep, so the flat middle meets the rim without a visible seam).
 */
export function bend(d: number, bezel = BEZEL): number {
  if (d <= 0) return 1
  if (d >= bezel) return 0
  const x = 1 - d / bezel
  return x * x * (3 - 2 * x)
}

/**
 * The displacement map for a w×h rounded rect of radius r, as RGBA bytes: R/G = 128 + inward
 * normal × bend × 127 (x, y), B unused, A opaque. Pure, for the unit test.
 */
export function lensMap(w: number, h: number, r: number, bezel = BEZEL): Uint8ClampedArray<ArrayBuffer> {
  const px = new Uint8ClampedArray(new ArrayBuffer(w * h * 4))
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Distance into the shape and the inward normal, from the rounded-rect signed distance.
      const cx = x + 0.5 - w / 2
      const cy = y + 0.5 - h / 2
      const qx = Math.abs(cx) - (w / 2 - rr)
      const qy = Math.abs(cy) - (h / 2 - rr)
      let nx: number
      let ny: number
      let depth: number
      if (qx > 0 && qy > 0) {
        const len = Math.hypot(qx, qy) || 1
        depth = rr - len
        nx = qx / len
        ny = qy / len
      } else if (qx > qy) {
        depth = -qx + rr
        nx = 1
        ny = 0
      } else {
        depth = -qy + rr
        nx = 0
        ny = 1
      }
      const k = bend(depth, bezel)
      // Inward: sample from nearer the middle, so the rim never reads past the surface's edge.
      const dx = -Math.sign(cx) * nx * k
      const dy = -Math.sign(cy) * ny * k
      const i = (y * w + x) * 4
      px[i] = 128 + dx * 127
      px[i + 1] = 128 + dy * 127
      px[i + 2] = 128
      px[i + 3] = 255
    }
  }
  return px
}

function mapUrl(w: number, h: number, r: number, bezel: number): string {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')
  if (!g) return ''
  g.putImageData(new ImageData(lensMap(w, h, r, bezel), w, h), 0, 0)
  return c.toDataURL('image/png')
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v))
  return e
}

/** One channel of the backdrop, displaced by the map, as `result`; returns the displacement step. */
function channel(f: SVGFilterElement, keep: 0 | 1 | 2, result: string): SVGFEDisplacementMapElement {
  const d = el('feDisplacementMap', { in: 'soft', in2: 'map', scale: 0, xChannelSelector: 'R', yChannelSelector: 'G', result: `${result}-d` })
  f.appendChild(d)
  const rows = [0, 1, 2].map((c) => (c === keep ? (c === 0 ? '1 0 0 0 0' : c === 1 ? '0 1 0 0 0' : '0 0 1 0 0') : '0 0 0 0 0'))
  f.appendChild(el('feColorMatrix', { in: `${result}-d`, type: 'matrix', values: `${rows.join(' ')} 0 0 0 1 0`, result }))
  return d
}

interface Lens {
  id: string
  filter: SVGFilterElement
  image: SVGFEImageElement
  /** The red, green and blue displacement steps. */
  bends: SVGFEDisplacementMapElement[]
}

function makeLens(): Lens {
  const id = `ai-lens-${++seq}`
  // sRGB: the map's bytes must reach feDisplacementMap as written, not through a linear-light curve.
  const filter = el('filter', { id, x: 0, y: 0, width: '100%', height: '100%', filterUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' })
  const image = el('feImage', { x: 0, y: 0, width: 1, height: 1, preserveAspectRatio: 'none', result: 'map' })
  filter.appendChild(image)
  // A light frost first, so the bent rim reads as glass and the middle stays calm over live text.
  filter.appendChild(el('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: 5, edgeMode: 'duplicate', result: 'soft' }))
  const bends = [channel(filter, 0, 'r'), channel(filter, 1, 'g'), channel(filter, 2, 'b')]
  filter.appendChild(el('feComposite', { in: 'r', in2: 'g', operator: 'arithmetic', k1: 0, k2: 1, k3: 1, k4: 0, result: 'rg' }))
  filter.appendChild(el('feComposite', { in: 'rg', in2: 'b', operator: 'arithmetic', k1: 0, k2: 1, k3: 1, k4: 0, result: 'rgb' }))
  filter.appendChild(el('feColorMatrix', { in: 'rgb', type: 'saturate', values: 1.7 }))
  host().appendChild(filter)
  return { id, filter, image, bends }
}

/**
 * Refract the backdrop of `ref`'s element (an `.ai-glass` surface) through a liquid glass lens.
 * `key` changes when the element is swapped for another (Summon's collapsed and open bars share a
 * ref). Off when `on` is false (the solid fallback). Sets `--ai-lens` and `.ai-liquid` on it.
 */
export function useLiquidGlass(ref: RefObject<HTMLElement | null>, on: boolean, key?: unknown): void {
  useEffect(() => {
    const node = ref.current
    if (!on || !node || typeof ResizeObserver === 'undefined') return
    const lens = makeLens()
    let size = ''
    let timer = 0
    const draw = () => {
      const w = Math.round(node.offsetWidth)
      const h = Math.round(node.offsetHeight)
      if (w < 2 || h < 2 || `${w}x${h}` === size) return
      size = `${w}x${h}`
      const r = parseFloat(getComputedStyle(node).borderTopLeftRadius) || 0
      // A short surface (the 32 px collapsed bar) gets a narrower, gentler rim, so it keeps a flat
      // middle instead of bending all the way across.
      const bezel = Math.min(BEZEL, Math.floor(Math.min(w, h) / 4))
      const shift = (SHIFT * bezel) / BEZEL
      lens.bends.forEach((b, i) => b.setAttribute('scale', String(shift * 2 * (1 + DISPERSION[i as 0 | 1 | 2]))))
      lens.filter.setAttribute('width', String(w))
      lens.filter.setAttribute('height', String(h))
      lens.image.setAttribute('width', String(w))
      lens.image.setAttribute('height', String(h))
      lens.image.setAttribute('href', mapUrl(w, h, r, bezel))
    }
    // While it springs open the old map stretches with the box; the exact one follows when it rests.
    const ro = new ResizeObserver(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(draw, 90)
    })
    draw()
    ro.observe(node)
    node.style.setProperty('--ai-lens', `url(#${lens.id})`)
    node.classList.add('ai-liquid')
    return () => {
      ro.disconnect()
      window.clearTimeout(timer)
      node.style.removeProperty('--ai-lens')
      node.classList.remove('ai-liquid')
      lens.filter.remove()
    }
  }, [ref, on, key])
}
