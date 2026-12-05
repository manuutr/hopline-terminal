import { describe, expect, it } from 'vitest'
import { imageWins } from '../src/renderer/src/features/ai/paste'

describe('pasting an image with text beside it', () => {
  it('attaches the image when the text only names it', () => {
    expect(imageWins('')).toBe(true)
    expect(imageWins('  ')).toBe(true)
    expect(imageWins('https://wiki.example/diagrams/core.png')).toBe(true)
    expect(imageWins('/home/me/Pictures/rack.png')).toBe(true)
  })
  it('keeps prose and spreadsheet cells as text', () => {
    expect(imageWins('Gi1/0/1\tup')).toBe(false)
    expect(imageWins('the uplink is down')).toBe(false)
    expect(imageWins('line one\nline two')).toBe(false)
  })
})
