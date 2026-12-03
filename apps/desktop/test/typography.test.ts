import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The font policy (design/typography.tsx, VISUAL-DIRECTION.md "Type"): the system UI face for the UI;
 * mono only for terminal, code, commands, hostnames, addresses and config. These checks catch the
 * usual slips: a platform code, a protocol pill or a status-bar label drawn in mono, and colour on
 * a platform chip (G15).
 */
const src = join(__dirname, '../src/renderer/src')
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : /\.(tsx?|css)$/.test(f) ? [join(d, f)] : []))
const files = walk(src)
const read = (f: string) => readFileSync(join(src, f), 'utf8')
const css = ['styles/tokens.css', 'styles.css'].map(read).join('\n')

describe('font policy', () => {
  it('platform codes are never mono, and use the one chip where they label a row', () => {
    const bad: string[] = []
    for (const f of files) {
      readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        if (/PLATFORM_SHORT\[/.test(line) && /font-mono/.test(line)) bad.push(`${relative(src, f)}:${i + 1}`)
      })
    }
    expect(bad).toEqual([])
  })

  it('protocol pills are UI text, not mono', () => {
    const bad: string[] = []
    for (const f of files) {
      readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        // `{session.protocol}` alone in a mono element is the pill; host:port lines carry the protocol too, as a condition.
        if (/font-mono[^>]*>\{[a-z.]*\.protocol(\.toUpperCase\(\))?\}/.test(line)) bad.push(`${relative(src, f)}:${i + 1}`)
      })
    }
    expect(bad).toEqual([])
  })

  it('the status bar mode, the echo RTT and the trust bar destination are UI text', () => {
    expect(read('features/liveness/StatusVitals.tsx')).not.toMatch(/data-cli-mode[^>]*font-mono/)
    expect(read('features/terminal/ConnectionStrip.tsx')).not.toMatch(/font-mono[^>]*aria-label="Device echo round trip"/)
    expect(read('features/ai/TrustBar.tsx')).not.toMatch(/ai-destination-(label|short)"[^>]*font-mono/)
  })

  it('mono does not spread: the count of font-mono uses only goes down', () => {
    // 207 before the foundation pass (G16). Lower this when you remove more; never raise it for a label.
    const count = files.filter((f) => !f.endsWith('.css')).reduce((n, f) => n + (readFileSync(f, 'utf8').match(/font-mono/g)?.length ?? 0), 0)
    expect(count).toBeLessThanOrEqual(186)
  })

  it('the helpers say which face to use', () => {
    const t = read('design/typography.tsx')
    expect(t).toMatch(/export const dataText = 'font-mono'/)
    expect(t).toMatch(/export const uiNum = 'font-sans tabular-nums'/)
  })
})

describe('platform chips (G15)', () => {
  const rule = /\.platform-chip \{([^}]*)\}/.exec(css)?.[1] ?? ''
  it('one neutral chip: UI face, muted text on the active fill, no state colour', () => {
    expect(rule).toMatch(/var\(--font-ui\)/)
    expect(rule).toMatch(/color: var\(--c-fg-muted\)/)
    expect(rule).toMatch(/background: var\(--c-active\)/)
    expect(rule).not.toMatch(/accent|warn|danger|ok|info/)
  })
  it('no per-vendor tones are left', () => {
    const hits = files.filter((f) => /vendor-(chip|eos|fos|default)/.test(readFileSync(f, 'utf8'))).map((f) => relative(src, f))
    expect(hits).toEqual([])
  })
})
