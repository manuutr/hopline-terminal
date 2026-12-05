import { describe, expect, it } from 'vitest'
import { bend, BEZEL, lensMap } from '../src/renderer/src/features/ai/liquid'

const at = (px: Uint8ClampedArray, w: number, x: number, y: number) => [px[(y * w + x) * 4]!, px[(y * w + x) * 4 + 1]!]

describe('liquid glass lens map', () => {
  it('bends fully at the rim and not at all past the bezel', () => {
    expect(bend(0)).toBe(1)
    expect(bend(BEZEL)).toBe(0)
    expect(bend(BEZEL / 2)).toBeCloseTo(0.5)
  })

  it('leaves the middle flat and pulls every edge inward', () => {
    const w = 200
    const h = 60
    const px = lensMap(w, h, 12)
    expect(at(px, w, 100, 30)).toEqual([128, 128])
    const [lx] = at(px, w, 0, 30)
    const [rx] = at(px, w, w - 1, 30)
    const [, ty] = at(px, w, 100, 0)
    const [, by] = at(px, w, 100, h - 1)
    // Left samples rightward, right leftward, top downward, bottom upward.
    expect(lx).toBeGreaterThan(200)
    expect(rx).toBeLessThan(56)
    expect(ty).toBeGreaterThan(200)
    expect(by).toBeLessThan(56)
  })

  it('bends a corner along its diagonal', () => {
    const w = 120
    const px = lensMap(w, 80, 16)
    const [x, y] = at(px, w, 3, 3)
    expect(x).toBeGreaterThan(128)
    expect(y).toBeGreaterThan(128)
    expect(Math.abs(x! - y!)).toBeLessThan(4)
  })
})
