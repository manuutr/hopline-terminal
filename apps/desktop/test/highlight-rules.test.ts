import { describe, expect, it } from 'vitest'
import { checkPattern, checkRegex, LIMITS, NETWORK_SET, ruleRegExp, ruleCost, selectedRules, type HighlightRule } from '../src/shared/highlight-rules'

const rule = (pattern: string, match: HighlightRule['match'] = 'regex', extra: Partial<HighlightRule> = {}): HighlightRule => ({
  id: 'r', pattern, match, caseSensitive: true, fg: 'red', bg: null, bold: false, underline: false, enabled: true, ...extra
})

/**
 * Wall-clock backstop for the regex timing tests. The machine-independent checks are checkRegex
 * and the work-unit budget; this only catches a catastrophic shape (a refused one takes several
 * seconds). Hosted CI runners (Windows in particular) run these loops about 5x slower than a
 * workstation, so they get more room.
 */
const WALL_MS = process.env['CI'] ? 2500 : 1000

describe('checkRegex', () => {
  it.each([
    'err-disabled',
    '%LINK-3-UPDOWN',
    '%[\\w-]+-[0-2]-[A-Z0-9_]+',
    '%.*-[0-2]-',
    '\\bdeny\\b',
    '^\\s*shutdown$',
    '(?:deny|drop|reject) \\S+',
    '\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}',
    '[A-F0-9]{4}\\.[A-F0-9]{4}',
    'BGP-5-ADJCHANGE.*Down',
    'a\\x41\\u00e9\\/\\-\\.',
    'Vlan\\d+',
    '\\s*x\\s*'
  ])('accepts %s', (p) => {
    expect(checkRegex(p)).toBeNull()
    expect(() => new RegExp(p)).not.toThrow()
  })

  it.each([
    // Classic catastrophic backtracking: nested and repeated groups.
    ['(a+)+$', /group cannot be repeated/],
    ['(a*)*b', /group cannot be repeated/],
    ['(a|a)*$', /group cannot be repeated/],
    ['(a|aa)+$', /group cannot be repeated/],
    ['(.*a){12}', /group cannot be repeated/],
    ['(\\w+\\s?)+$', /group cannot be repeated/],
    ['^(([a-z])+.)+[A-Z]([a-z])+$', /group cannot be repeated/],
    // Polynomial: several open-ended repeats over the same characters.
    ['\\s*\\s*\\s*x', /one open-ended repeat/],
    ['a*a*a*b', /one open-ended repeat/],
    ['a+a+b', /one open-ended repeat/],
    ['.*\\w{0,31}\\w{0,31}x', /too many ways|slow on long lines/],
    // Exponential with no groups at all, through the repeat count.
    ['a?'.repeat(30) + 'a'.repeat(30), /at most 8 repeats/],
    // Exponential through alternation without repeats.
    ['(a|a)'.repeat(12) + 'b', /too many ways/],
    // Not regular, or not ours to support.
    ['(a)\\1', /Back-references/],
    ['(?<n>a)\\k<n>', /Named groups/],
    ['foo(?=bar)', /Lookaheads/],
    ['foo(?!bar)', /Lookaheads/],
    ['(?<=foo)bar', /Lookbehinds/],
    ['(?<!foo)bar', /Lookbehinds/],
    ['\\p{L}+', /\\p is not supported/],
    ['\\cA', /\\c is not supported/],
    // Malformed or pointless.
    ['', /Enter a pattern/],
    ['x'.repeat(LIMITS.pattern + 1), /under 200/],
    ['a**', /Two repeats/],
    ['a++', /Two repeats/],
    ['*a', /Nothing to repeat/],
    ['^*', /anchor/],
    ['a{2,1}', /must not be smaller/],
    ['a{0,500}', /above 100/],
    ['a{', /Escape a literal \{/],
    ['a]', /Escape a literal \]/],
    ['[]', /at least one character/],
    ['[abc', /Close the \[/],
    ['(abc', /Close the \(/],
    ['abc)', /without a matching/],
    ['a*', /match empty text/],
    ['x?|y', /match empty text/],
    ['\\b', /match empty text/],
    ['abc\\', /lone/]
  ])('refuses %s', (p, msg) => {
    expect(checkRegex(p)).toMatch(msg)
  })

  it.each([
    // Long fixed repeats add no choices but lengthen every attempt.
    ['.*\\w?\\w?\\w{100}\\w{100}x', /slow on long lines/],
    ['.*\\w{100}x', /slow on long lines/],
    ['\\w{0,100}\\w{0,4}\\w{100}\\w{100}x', /too many ways/],
    ['.*\\w{0,4}\\w{0,4}x', /slow on long lines/]
  ])('refuses the slow but group-free %s', (p, msg) => {
    expect(checkRegex(p)).toMatch(msg)
  })

  // The most expensive shapes the validator still accepts, each on lines built to make it backtrack.
  it.each([
    '.*\\w{0,3}x',
    '.*\\w{15}x',
    '.*aaaaaaaaaaaaaaab',
    '.*\\w{0,2}x',
    '\\s*\\w?\\w?y$',
    '.*(?:a|b)x',
    '\\w{0,100}\\w{0,4}x',
    '\\w{0,63}\\w{0,7}x',
    '\\w{0,7}\\w{0,7}\\w{0,3}a?x',
    'a?'.repeat(8) + 'a'.repeat(8) + 'b',
    '\\w{100}\\w{100}\\w{100}x',
    '%.*-[0-2]-',
    '%[\\w-]+-[0-2]-[A-Z0-9_]+'
  ])('a full terminal of %s stays fast on any hostile line', (p) => {
    expect(checkRegex(p)).toBeNull()
    const re = ruleRegExp(rule(p, 'regex', { caseSensitive: false }))!
    const lines = ['a'.repeat(LIMITS.scan), ' '.repeat(LIMITS.scan), 'ab'.repeat(LIMITS.scan / 2), '%-'.repeat(LIMITS.scan / 2), 'a-0-'.repeat(LIMITS.scan / 4)]
    for (const line of lines) {
      const t0 = performance.now()
      for (let i = 0; i < LIMITS.active; i++) {
        re.lastIndex = 0
        for (let m = re.exec(line); m; m = re.exec(line)) if (!m[0]) re.lastIndex++
      }
      // The most rules a terminal uses, all of this shape, on one line. Refused shapes take several seconds.
      expect(performance.now() - t0, line.slice(0, 8)).toBeLessThan(WALL_MS)
    }
  })
})

describe('rules', () => {
  it('matches a literal word with - as part of the word', () => {
    const re = ruleRegExp(rule('disabled', 'word'))!
    expect('port disabled now'.match(re)).toEqual(['disabled'])
    expect('err-disabled'.match(re)).toBeNull()
    expect(ruleRegExp(rule('%LINK-3-UPDOWN', 'word'))!.test('%LINK-3-UPDOWN: Interface')).toBe(true)
  })

  it('escapes literal text and honours case', () => {
    const re = ruleRegExp(rule('a.b(c)', 'text', { caseSensitive: false }))!
    expect('xA.B(C)y'.match(re)).toEqual(['A.B(C)'])
    expect('axb(c)'.match(re)).toBeNull()
  })

  it('literal patterns are never treated as regex', () => {
    expect(checkPattern('(a+)+', 'text')).toBeNull()
    expect(checkPattern('   ', 'word')).toMatch(/Enter/)
  })

  it('refused rules do not compile', () => {
    expect(ruleRegExp(rule('(a+)+'))).toBeNull()
  })

  it('the Network examples pass the validator', () => {
    for (const r of NETWORK_SET.rules) expect(checkPattern(r.pattern, r.match), r.pattern).toBeNull()
  })

  it('resolves the selection in list order, enabled rules only, ignoring unknown ids', () => {
    const mine = { id: 'mine', name: 'Mine', rules: [rule('a'), rule('b', 'regex', { enabled: false })] }
    const got = selectedRules([mine], ['network', 'gone', 'mine'])
    expect(got.map((r) => r.pattern)).toEqual(['a', ...NETWORK_SET.rules.map((r) => r.pattern)])
    expect(selectedRules([mine], [])).toEqual([])
  })
})

/**
 * Security review 1.5 M5: each of these passes the per-start limit, but 64 of them took seconds per
 * line. The rules a terminal actually uses (selectedRules) are bounded together, so a full terminal
 * of the review's shapes stays under the same 1,000 ms bar on the line built to make them backtrack.
 */
describe('total cost of the rules in effect (review 1.5 M5)', () => {
  const ROW = 'Gi1 0 1 is up  line protocol is up  Hardware is Gigabit Ethernet address is 0011 2233 4455 bia 0011 2233 4455 MTU 1500 bytes BW 1000000 Kbit  '
  const shapes: [string, string[]][] = [
    ['\\w{0,7}\\w{0,7}\\w{0,7}\\w{100}x', ['a'.repeat(LIMITS.scan), ROW.repeat(4).slice(0, LIMITS.scan)]],
    ['[\\w -]{0,7}[\\w -]{0,7}[\\w -]{0,7}[\\w -]{60}~', [ROW, ROW.repeat(4).slice(0, LIMITS.scan), 'a'.repeat(LIMITS.scan)]],
    ['\\w{0,63}\\w{0,7}\\w{50}x', ['a'.repeat(LIMITS.scan)]],
    ['\\w{0,100}\\w{0,4}\\w{20}x', ['a'.repeat(LIMITS.scan)]]
  ]

  it.each(shapes)('a full terminal of %s stays under 1,000 ms per line', (p, lines) => {
    expect(checkRegex(p)).toBeNull() // still a valid rule on its own
    const set = { id: 'mine', name: 'Mine', rules: Array.from({ length: LIMITS.active }, (_, i) => ({ ...rule(p, 'regex', { caseSensitive: false }), id: `r${i}` })) }
    const used = selectedRules([set], ['mine'])
    // The budget in work units (machine-independent); the timing below is the backstop.
    expect(used.reduce((n, r) => n + ruleCost(r), 0)).toBeLessThanOrEqual(LIMITS.total)
    expect(used.length).toBeGreaterThan(0)
    expect(used.length).toBeLessThan(LIMITS.active)
    const res = used.map((r) => ruleRegExp(r)!)
    for (const line of lines) {
      const t0 = performance.now()
      for (const re of res) {
        re.lastIndex = 0
        for (let m = re.exec(line); m; m = re.exec(line)) if (!m[0]) re.lastIndex++
      }
      expect(performance.now() - t0, line.slice(0, 8)).toBeLessThan(WALL_MS)
    }
  })

  it('cheap rules still all run, and a costly one does not crowd out the cheap ones after it', () => {
    const cheap = Array.from({ length: 60 }, (_, i) => ({ ...rule(`word${i}`, 'word'), id: `c${i}` }))
    expect(selectedRules([{ id: 'mine', name: 'Mine', rules: cheap }], ['mine'])).toHaveLength(60)
    const heavy = Array.from({ length: 10 }, (_, i) => ({ ...rule('\\w{0,7}\\w{0,7}\\w{0,7}\\w{100}x'), id: `h${i}` }))
    const got = selectedRules([{ id: 'mine', name: 'Mine', rules: [...heavy, ...cheap.slice(0, 4)] }], ['mine'])
    expect(got.filter((r) => r.id.startsWith('c'))).toHaveLength(4)
    expect(got.filter((r) => r.id.startsWith('h')).length).toBeLessThan(10)
  })

  it('a stored rule the validator now refuses is skipped, not thrown on', () => {
    const got = selectedRules([{ id: 'mine', name: 'Mine', rules: [rule('(a+)+'), rule('ok', 'word')] }], ['mine'])
    expect(got.map((r) => r.pattern)).toEqual(['ok'])
  })

  it('costs are in order: a literal is far cheaper than the costliest accepted regex', () => {
    expect(ruleCost(rule('deny', 'word'))).toBeLessThan(ruleCost(rule('\\w{0,7}\\w{0,7}\\w{0,7}\\w{100}x')) / 1000)
    expect(ruleCost(rule('(a+)+'))).toBe(Infinity)
  })
})
