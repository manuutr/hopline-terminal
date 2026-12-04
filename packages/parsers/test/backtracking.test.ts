import { describe, expect, it } from 'vitest'
import { compilePyRegex, pyMatch } from '../src/pyre'
import { TEMPLATES } from '../src/templates.generated'

/**
 * The bundled templates' rules run in the main process (bounded by a vm timeout). A rule that
 * backtracks exponentially costs that timeout on every parse and loses the table. These guard the
 * local PATCHES in scripts/fetch-templates.mjs and catch new cases after a template refresh.
 */

/** Each rule of a template as a regex, `${VALUE}` replaced by its pattern, `$$` by `$`. */
function rules(text: string): { line: string; re: RegExp }[] {
  const vals: Record<string, string> = {}
  for (const l of text.split('\n')) {
    const m = /^Value\s+(?:(?:Filldown|Required|List|Key|Fillup),?\s*)*(\w+)\s+(\(.*\))\s*$/.exec(l)
    if (m) vals[m[1]!] = m[2]!
  }
  const out: { line: string; re: RegExp }[] = []
  for (const l of text.split('\n')) {
    const m = /^\s+(\^.*?)(?:\s+->.*)?$/.exec(l)
    if (!m) continue
    const src = m[1]!.replace(/\$\{(\w+)\}/g, (_, n: string) => `(?P<${n}>${(vals[n] ?? '(.*)').slice(1, -1)})`).replace(/\$\$/g, '$')
    try {
      out.push({ line: l.trim(), re: compilePyRegex(src) })
    } catch {
      // Not every rule converts standalone (back-references to values); the parser tests cover those.
    }
  }
  return out
}

describe('template rules do not backtrack exponentially', () => {
  it('rewritten separator rules match exactly the lines the upstream ones did', () => {
    const pairs: [string, string][] = [
      ['^(\\s*-*)*\\s*$', '^[\\s-]*$'],
      ['^(-+\\s*)+$', '^-[-\\s]*$']
    ]
    // Short lines, so the upstream patterns answer quickly.
    const lines = ['', ' ', '-', '---', '--- ---', '  ---  ', '\t-- --\t', '--- x', 'x ---', '-x-', ' - - ', '----a', 'a', '   ', '-- --  --- ', '—']
    for (const [upstream, ours] of pairs) {
      const a = compilePyRegex(upstream)
      const b = compilePyRegex(ours)
      for (const s of lines) expect(!!pyMatch(b, s), `${ours} on ${JSON.stringify(s)}`).toBe(!!pyMatch(a, s))
    }
  })

  it('every bundled rule answers adversarial lines quickly', () => {
    const units = ['-', ' ', 'a', '1', ':', '.', ',', '/', '- ', 'a ', '1 ', 'a:', '1.', 'a,', '1/', 'ab ', '  a', 'a-', '-a', '1:', 'a.']
    const inputs = units.flatMap((u) => ['!', 'X', ' X', ''].map((tail) => u.repeat(Math.ceil(28 / u.length)) + tail))
    const slow: string[] = []
    for (const [file, text] of Object.entries(TEMPLATES)) {
      for (const { line, re } of rules(text)) {
        for (const s of inputs) {
          const t = performance.now()
          pyMatch(re, s)
          // The upstream separator rules took 3 to 16 s here; a fast rule takes well under 50 ms.
          if (performance.now() - t > 500) {
            slow.push(`${file}: ${line} on ${JSON.stringify(s)}`)
            break
          }
        }
      }
    }
    expect(slow).toEqual([])
  }, 120_000)
})
