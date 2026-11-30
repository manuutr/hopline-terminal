/**
 * Device echo round-trip history for the RTT sparkline (docs/design/LIVENESS-AI.md §3): the last
 * 60 samples per tab, kept in the renderer (main only sends the latest one).
 */
export const RTT_SAMPLES = 60

/** A new ring with `v` appended, oldest samples dropped past `max`. */
export function pushSample(ring: readonly number[] | undefined, v: number, max = RTT_SAMPLES): number[] {
  const next = ring ? ring.slice(Math.max(0, ring.length - max + 1)) : []
  next.push(v)
  return next
}

/**
 * Polyline points for `samples` in a `w`×`h` box (1 px inset so the 1 px stroke is never clipped),
 * scaled to the samples' own range. Null under two samples: one point is not a line.
 */
export function sparkPoints(samples: readonly number[], w: number, h: number, inset = 1): { points: string; last: { x: number; y: number } } | null {
  if (samples.length < 2) return null
  let min = Infinity
  let max = -Infinity
  for (const s of samples) {
    if (s < min) min = s
    if (s > max) max = s
  }
  const span = max - min
  const dx = (w - inset * 2) / (samples.length - 1)
  const round = (n: number) => Math.round(n * 10) / 10
  const ys = samples.map((s) => (span === 0 ? h / 2 : inset + (h - inset * 2) * (1 - (s - min) / span)))
  const points = ys.map((y, i) => `${round(inset + i * dx)},${round(y)}`).join(' ')
  return { points, last: { x: round(inset + (samples.length - 1) * dx), y: round(ys.at(-1)!) } }
}
