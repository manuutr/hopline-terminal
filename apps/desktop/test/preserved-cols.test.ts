import { describe, expect, it } from 'vitest'
import { MAX_TABLE_COLS, preservedCols } from '../src/renderer/src/features/terminal/wide'

/** Wide output: keep table widths, never a width the terminal canvas cannot draw sharply. */
describe('preservedCols', () => {
  it('keeps a real table at its width', () => {
    expect(preservedCols(180, 0, 8, 2)).toBe(180)
    expect(preservedCols(0, 240, 8, 1)).toBe(240)
  })

  it('drops a "table" that is really a long log line, so the output wraps', () => {
    // FortiOS `execute log display`: thousands of columns with double spaces in them.
    expect(preservedCols(5673, 0, 8, 2)).toBe(0)
    expect(preservedCols(MAX_TABLE_COLS + 1, 0, 8, 1)).toBe(0)
  })

  it('caps deep scrollback history at the limit instead of dropping it', () => {
    expect(preservedCols(0, 5673, 8, 1)).toBe(MAX_TABLE_COLS)
  })

  it('never exceeds what fits on a 16k canvas at the display scale', () => {
    // 20 px cells on a 3x display: 16000 / 60 = 266 columns.
    expect(preservedCols(400, 0, 20, 3)).toBe(0)
    expect(preservedCols(200, 400, 20, 3)).toBe(266)
  })
})
