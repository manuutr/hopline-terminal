/**
 * Springs (docs/design/VISUAL-DIRECTION.md, "Motion vocabulary"). Pure maths, no DOM: the CSS
 * tokens in styles.css (`--spring-*` and `--spring-*-duration`) are this sampler's output, and
 * test/motion.test.ts checks that they still match.
 *
 * A spring is mass 1, stiffness k and damping c. ζ = c / (2√k) is the damping ratio (1 = no
 * overshoot) and the response is 2π / √k seconds. A spring has no fixed duration: it ends when it
 * is within 0.1 % of the target and nearly still.
 */
export interface Spring {
  stiffness: number
  damping: number
}

export const SPRINGS = {
  /** ζ 1.0, response 0.25 s: press release, toggle thumb, segmented, indicators. */
  snappy: { stiffness: 632, damping: 50 },
  /** ζ 1.0, response 0.35 s: popovers, menus, the dock, disclosures, list reflow. */
  smooth: { stiffness: 322, damping: 36 },
  /** ζ 0.9, response 0.40 s: dialogs and sheets. */
  sheet: { stiffness: 247, damping: 28 },
  /** ζ 0.8, response 0.30 s: only after a drag, when the gesture carried momentum. */
  release: { stiffness: 439, damping: 34 }
} as const satisfies Record<string, Spring>

export type SpringName = keyof typeof SPRINGS

const STEP = 1 / 1000

/**
 * Simulate a spring from 0 to 1 with an initial velocity (in units of the whole distance per
 * second, so 2 means "moving at twice the distance per second"). Returns positions every `every`
 * seconds and the settle time in ms.
 */
export function simulate(spring: Spring, velocity = 0, every = 1 / 60): { points: number[]; duration: number } {
  let x = 0
  let v = velocity
  let t = 0
  const points = [0]
  let next = every
  // Semi-implicit Euler at 1 ms: stable for these stiffnesses and exact enough to sample.
  while (t < 3) {
    const a = -spring.stiffness * (x - 1) - spring.damping * v
    v += a * STEP
    x += v * STEP
    t += STEP
    if (t >= next - STEP / 2) {
      points.push(x)
      next += every
    }
    if (Math.abs(1 - x) < 0.001 && Math.abs(v) < 0.01) break
  }
  points[points.length - 1] = 1
  return { points, duration: Math.round(t * 1000) }
}

const round = (n: number) => String(Math.round(n * 1000) / 1000).replace(/^0\./, '.').replace(/^-0\./, '-.')

/** A CSS `linear()` easing that draws the spring over its own duration. */
export function springEasing(spring: Spring | SpringName, velocity = 0): { easing: string; duration: number } {
  const s = typeof spring === 'string' ? SPRINGS[spring] : spring
  const every = 1 / 60
  const { points } = simulate(s, velocity, every)
  const span = (points.length - 1) * every
  // Keep a sample only where the curve bends: shorter, same curve (each point carries its time).
  const out: string[] = ['0']
  let last = 0
  // A chord from the last kept sample to j is fine while every sample under it is within 0.004.
  const fits = (j: number) => {
    for (let m = last + 1; m < j; m++) {
      const straight = points[last]! + ((points[j]! - points[last]!) * (m - last)) / (j - last)
      if (Math.abs(points[m]! - straight) > 0.004) return false
    }
    return true
  }
  for (let i = 1; i < points.length - 1; i++) {
    if (fits(i + 1)) continue
    out.push(`${round(points[i]!)} ${Math.round(((i * every) / span) * 1000) / 10}%`)
    last = i
  }
  out.push('1')
  return { easing: `linear(${out.join(', ')})`, duration: Math.round(span * 1000) }
}

/** Damping ratio and response (s), for docs and tests. */
export function describeSpring(s: Spring): { ratio: number; response: number } {
  return { ratio: s.damping / (2 * Math.sqrt(s.stiffness)), response: (2 * Math.PI) / Math.sqrt(s.stiffness) }
}
