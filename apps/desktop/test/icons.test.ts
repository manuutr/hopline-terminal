import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * One icon scale (tokens.css --icon-*, the svg.lucide rules in styles.css): 16 px chrome at stroke
 * 1.5, 14 px inline and 12 px in the status bar at 1.75. No 10 px icons except the one deliberate
 * micro glyph (.icon-micro), and no per-icon stroke widths (the CSS rule wins over them anyway).
 */
const src = join(__dirname, '../src/renderer/src')
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.tsx$/.test(f) ? [join(d, f)] : []))
const tsx = walk(src).map((f) => ({ f: relative(src, f), text: readFileSync(f, 'utf8') }))
const css = ['styles/tokens.css', 'styles.css'].map((f) => readFileSync(join(src, f), 'utf8')).join('\n')

describe('icon scale', () => {
  it('the tokens and the global rule carry the scale', () => {
    for (const t of ['--icon-chrome: 16px', '--icon-inline: 14px', '--icon-status: 12px', '--icon-stroke: 1.5px', '--icon-stroke-small: 1.75px']) expect(css).toContain(t)
    expect(css).toMatch(/svg\.lucide \{\n\s*stroke-width: var\(--icon-stroke\);/)
    expect(css).toMatch(/\[class\*='svg\]:size-3'\] svg\.lucide,\n\s*\[data-statusbar\] svg\.lucide \{\n\s*stroke-width: var\(--icon-stroke-small\);/)
  })

  it('no icon component sets its own stroke width', () => {
    const bad = tsx.flatMap(({ f, text }) => [...text.matchAll(/<[A-Z][A-Za-z0-9]*\b[^>]*\bstrokeWidth=/g)].map((m) => `${f}: ${m[0].slice(0, 60)}`))
    expect(bad).toEqual([])
  })

  it('no 10 px icons, except the micro glyph', () => {
    const bad = tsx.flatMap(({ f, text }) =>
      [...text.matchAll(/<[A-Z][A-Za-z0-9]*\b[^>]*className="[^"]*!?size-2\.5[^"]*"[^>]*\/>/g), ...text.matchAll(/\[&_svg\]:size-2\.5/g)]
        .filter((m) => !m[0].includes('icon-micro'))
        .map((m) => `${f}: ${m[0].slice(0, 80)}`)
    )
    expect(bad).toEqual([])
  })
})
