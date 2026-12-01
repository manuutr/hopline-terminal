/**
 * Custom output highlighting rules: the engineer's own patterns, painted on top of the built-in
 * network highlighter (renderer lib/highlight.ts). Display only, like the built-in colouring.
 *
 * Patterns run on the paint path for every line a device prints, and a pattern can come from an
 * imported file, so a regex is only accepted if it cannot backtrack catastrophically. Safety comes
 * from the accepted subset, a cost budget for all rules in effect together (`LIMITS.total`), and a
 * per-chunk time budget in the painter (renderer lib/highlight.ts) after which user rules are
 * skipped for the rest of that chunk:
 *
 * - literals, `.`, classes (`[a-z]`, `\d \w \s` and negations), escaped punctuation, `^ $ \b \B`;
 * - groups `( )` and `(?: )` for alternation, but a group is never repeated (`(ab)+` is refused:
 *   nested repeats and repeated alternation are where exponential backtracking comes from);
 * - repeats `* + ? {n} {n,} {n,m}` on a single character or class only, at most {@link LIMITS}.repeats
 *   of them, at most one open-ended (`* + {n,}`), and a bounded backtracking cost: the product of
 *   the choices (alternatives, `{n,m}` ranges) times the characters one attempt can step through,
 *   kept much smaller when there is an open-ended repeat (each start position then tries every length);
 * - no back-references, lookarounds, named groups or Unicode property escapes.
 *
 * The scan is capped too: rules only look at the first {@link LIMITS}.scan characters of a line.
 * test/highlight-rules.test.ts times the worst accepted pattern on the worst line at these caps.
 */

/** Theme palette slots a rule may use (ANSI colours, so rules follow the terminal theme). */
export const PALETTE_SLOTS = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'
] as const
export type PaletteSlot = (typeof PALETTE_SLOTS)[number]

export const MATCH_TYPES = ['word', 'text', 'regex'] as const
export type RuleMatch = (typeof MATCH_TYPES)[number]

export interface HighlightRule {
  id: string
  pattern: string
  /** `word`: the text as a whole word; `text`: the text anywhere; `regex`: the restricted regex subset. */
  match: RuleMatch
  caseSensitive: boolean
  /** Foreground palette slot; null keeps the terminal's default foreground. */
  fg: PaletteSlot | null
  bg: PaletteSlot | null
  bold: boolean
  underline: boolean
  enabled: boolean
}

export interface HighlightRuleSet {
  id: string
  name: string
  rules: HighlightRule[]
}

export const LIMITS = {
  /** Characters in one pattern. */
  pattern: 200,
  /** Rules in one set. */
  rules: 50,
  /** User sets (the built-in Network set is not counted). */
  sets: 20,
  /** Repeats in one regex. */
  repeats: 8,
  /** Open-ended repeats (`* + {n,}`) in one regex, not counting one that ends the pattern. */
  unbounded: 1,
  /** Largest `{n,m}` bound. */
  bound: 100,
  /** Product of the choices a regex has (group alternatives, bounded repeat ranges). */
  ways: 512,
  /** Choices × characters one attempt steps through: a worst-case work estimate per start position... */
  cost: 65_536,
  /** ...and after an open-ended repeat, retried for every length it tries, so far smaller. */
  costUnbounded: 16,
  /** Characters of a line the rules look at. */
  scan: 512,
  /** Rules in effect in one terminal (all selected sets together); the rest are ignored. */
  active: 64,
  /**
   * Worst-case work of every rule in effect on one line together (`ruleCost` summed: choices ×
   * steps × scanned characters). Each rule alone stays under `cost`, but 64 of the costliest
   * accepted shapes took seconds per line (review 1.5 M5); a rule that would go over is skipped.
   * The worst accepted shapes run at up to ~4 ns per unit on a fast machine and ~3x that on a busy
   * CI runner, so 50 million units is ~200 ms of one line's worst case here and well under a
   * second there (200 million let it reach two). The built-in rules cost about 1 million in all.
   */
  total: 50_000_000
} as const

/** The built-in example set: in code, never stored, and read-only. */
export const NETWORK_SET_ID = 'network'
/** The set a fresh install starts with, used everywhere until the engineer changes the selection. */
export const DEFAULT_SET_ID = 'mine'

const rule = (id: string, pattern: string, match: RuleMatch, style: Partial<HighlightRule>): HighlightRule => ({
  id, pattern, match, caseSensitive: true, fg: null, bg: null, bold: false, underline: false, enabled: true, ...style
})

/**
 * Network examples. The built-in highlighter already colours these tokens (err-disabled red,
 * severity 0-3 syslog red and bold), so the examples add emphasis it does not: a background or an
 * underline, and `deny`, which the built-in leaves plain.
 */
export const NETWORK_SET: HighlightRuleSet = {
  id: NETWORK_SET_ID,
  name: 'Network examples',
  rules: [
    rule('net-sev', '%[\\w-]+-[0-2]-[A-Z0-9_]+', 'regex', { fg: 'brightWhite', bg: 'red', bold: true }),
    rule('net-errdis', 'err-disabled', 'word', { fg: 'brightWhite', bg: 'red' }),
    rule('net-updown', '%LINK-3-UPDOWN', 'text', { fg: 'black', bg: 'yellow' }),
    rule('net-deny', 'deny', 'word', { fg: 'red', bold: true, underline: true, caseSensitive: false })
  ]
}

export const DEFAULT_SETS: HighlightRuleSet[] = [{ id: DEFAULT_SET_ID, name: 'My rules', rules: [] }]

/** Set id format: lower-case letters, digits and dashes. */
export const SET_ID = /^[a-z0-9-]{1,40}$/

// ------------------------------------------------------------------ validator

const CLASS_ESCAPES = 'dDwWsS'
const CONTROL_ESCAPES = 'tnrfv'

/**
 * Why a regex is refused, in a sentence for the editor; null when it is accepted.
 * Only the subset described at the top of this file passes.
 */
export function checkRegex(p: string): string | null {
  const a = analyzeRegex(p)
  return typeof a === 'string' ? a : null
}

/**
 * The refusal, or the worst-case work one start position can cost: choices × characters stepped
 * through, and with an open-ended repeat, that many again for every length it tries (up to the
 * scanned line).
 */
function analyzeRegex(p: string): string | { perStart: number } {
  if (!p) return 'Enter a pattern.'
  if (p.length > LIMITS.pattern) return `Keep the pattern under ${LIMITS.pattern} characters.`
  // Per open group: alternatives so far, the shortest completed alternative, the current one's length.
  type Frame = { branches: number; minLen: number; cur: number }
  const stack: Frame[] = [{ branches: 1, minLen: Infinity, cur: 0 }]
  let last: 'atom' | 'assert' | 'group' | 'repeat' | null = null
  let repeats = 0
  let unbounded = 0
  let ways = 1
  // Characters one attempt can step through: each atom's largest repeat count, all alternatives summed.
  let steps = 0
  // Steps counted when the open-ended repeat was met: only what follows it is retried per length.
  let stepsAtOpen = -1
  // The latest repeat, so it can be let off when it turns out to end the pattern (or a top-level
  // alternative): nothing follows it, so it never backtracks.
  let tail: { unbounded: boolean; factor: number } | null = null
  const freeTail = () => {
    if (last !== 'repeat' || stack.length !== 1 || !tail) return
    if (tail.unbounded) unbounded--
    else ways /= tail.factor
  }
  const top = () => stack[stack.length - 1]!
  const atom = () => {
    steps += 1
    top().cur += 1
    last = 'atom'
  }
  const hex = (at: number, n: number) => new RegExp(`^[0-9a-fA-F]{${n}}$`).test(p.slice(at, at + n))

  // An escape at p[i] === '\\' inside or outside a class; returns its length, or a message.
  const escape = (i: number, inClass: boolean): number | string => {
    const d = p[i + 1]
    if (d === undefined) return 'The pattern ends with a lone \\.'
    if (CLASS_ESCAPES.includes(d) || CONTROL_ESCAPES.includes(d)) return 2
    if (d === 'b' || d === 'B') return inClass && d === 'B' ? '\\B is not allowed inside [ ].' : 2
    if (d === 'x') return hex(i + 2, 2) ? 4 : 'Write \\x with two hex digits, like \\x41.'
    if (d === 'u') return hex(i + 2, 4) ? 6 : 'Write \\u with four hex digits, like \\u00e9.'
    if (/\d/.test(d)) return 'Back-references (\\1) are not allowed.'
    if (d === 'k') return 'Back-references (\\k<name>) are not allowed.'
    if (/[A-Za-z]/.test(d)) return `\\${d} is not supported. Escape only punctuation.`
    return 2
  }

  for (let i = 0; i < p.length; ) {
    const c = p[i]!
    if (c === '\\') {
      const r = escape(i, false)
      if (typeof r === 'string') return r
      if (p[i + 1] === 'b' || p[i + 1] === 'B') last = 'assert'
      else atom()
      i += r
      continue
    }
    if (c === '[') {
      let j = i + 1
      if (p[j] === '^') j++
      if (p[j] === ']') return 'A character class needs at least one character, like [abc].'
      for (; j < p.length && p[j] !== ']'; ) {
        if (p[j] === '\\') {
          const r = escape(j, true)
          if (typeof r === 'string') return r
          j += r
        } else j++
      }
      if (j >= p.length) return 'Close the [ with a ].'
      atom()
      i = j + 1
      continue
    }
    if (c === '(') {
      if (p[i + 1] === '?') {
        const k = p[i + 2]
        if (k === '=' || k === '!') return 'Lookaheads (?= and (?! are not allowed.'
        if (k === '<' && (p[i + 3] === '=' || p[i + 3] === '!')) return 'Lookbehinds (?<= and (?<! are not allowed.'
        if (k === '<') return 'Named groups are not supported. Use (?: ) or ( ).'
        if (k !== ':') return 'Only ( ) and (?: ) groups are supported.'
        i += 3
      } else i += 1
      stack.push({ branches: 1, minLen: Infinity, cur: 0 })
      last = null
      continue
    }
    if (c === ')') {
      if (stack.length === 1) return 'There is a ) without a matching (.'
      const f = stack.pop()!
      ways *= f.branches
      top().cur += Math.min(f.minLen, f.cur)
      last = 'group'
      i++
      continue
    }
    if (c === '|') {
      freeTail()
      const f = top()
      f.minLen = Math.min(f.minLen, f.cur)
      f.cur = 0
      f.branches++
      last = null
      i++
      continue
    }
    if (c === '*' || c === '+' || c === '?' || c === '{') {
      let min: number
      let max: number | null
      let len = 1
      if (c === '{') {
        const m = /^\{(\d{1,4})(,(\d{0,4}))?\}/.exec(p.slice(i))
        if (!m) return 'Escape a literal { as \\{.'
        min = Number(m[1])
        max = m[2] === undefined ? min : m[3] === '' ? null : Number(m[3])
        if (max !== null && max < min) return `In {${min},${max}} the second number must not be smaller.`
        if (Math.max(min, max ?? 0) > LIMITS.bound) return `Repeat counts above ${LIMITS.bound} are not allowed.`
        len = m[0].length
      } else {
        min = c === '+' ? 1 : 0
        max = c === '?' ? 1 : null
      }
      if (last === null) return `Nothing to repeat before ${p.slice(i, i + len)}.`
      if (last === 'assert') return 'An anchor (^ $ \\b) cannot be repeated.'
      if (last === 'group') return 'A group cannot be repeated: repeat a single character or class instead. Repeated groups can hang on long lines.'
      if (last === 'repeat') return 'Two repeats in a row are not allowed.'
      if (p[i + len] === '?') len++ // lazy
      repeats++
      if (max === null) unbounded++
      else ways *= max - min + 1
      steps += (max ?? 1) - 1
      if (max === null && stepsAtOpen < 0) stepsAtOpen = steps
      tail = { unbounded: max === null, factor: max === null ? 1 : max - min + 1 }
      top().cur += min - 1
      last = 'repeat'
      i += len
      continue
    }
    if (c === '^' || c === '$') {
      last = 'assert'
      i++
      continue
    }
    if (c === ']' || c === '}') return `Escape a literal ${c} as \\${c}.`
    atom()
    i++
  }
  if (stack.length > 1) return 'Close the ( with a ).'
  freeTail()
  if (repeats > LIMITS.repeats) return `Use at most ${LIMITS.repeats} repeats (* + ? {n,m}).`
  if (unbounded > LIMITS.unbounded) return 'Use at most one open-ended repeat (* + or {n,}). Bound the others, like \\w{1,30}.'
  if (ways > LIMITS.ways || (unbounded ? ways * (steps - stepsAtOpen) > LIMITS.costUnbounded : ways * steps > LIMITS.cost))
    return unbounded
      ? 'The pattern could be slow on long lines. Next to an open-ended repeat (* + or {n,}), use fewer alternatives and smaller {n,m} counts.'
      : 'The pattern has too many ways to match. Use fewer alternatives or smaller {n,m} counts.'
  const f = top()
  if (Math.min(f.minLen, f.cur) < 1) return 'The pattern can match empty text. It must match at least one character.'
  try {
    new RegExp(p)
  } catch (e) {
    return `Not a valid pattern: ${(e as Error).message.replace(/^Invalid regular expression: /, '')}`
  }
  return { perStart: unbounded ? LIMITS.scan * Math.max(1, ways * (steps - stepsAtOpen)) : ways * Math.max(1, steps) }
}

/**
 * Worst-case work of one rule on one line: its per-start cost times the scanned characters
 * (review 1.5 M5). Infinity for a refused rule. A literal costs its length per start.
 */
export function ruleCost(r: Pick<HighlightRule, 'pattern' | 'match'>): number {
  if (r.match !== 'regex') return checkPattern(r.pattern, r.match) ? Infinity : r.pattern.length * LIMITS.scan
  const a = analyzeRegex(r.pattern)
  return typeof a === 'string' ? Infinity : a.perStart * LIMITS.scan
}

/** Why a rule's pattern is refused, or null. Literal patterns only need to be non-empty and short. */
export function checkPattern(pattern: string, match: RuleMatch): string | null {
  if (match === 'regex') return checkRegex(pattern)
  if (!pattern.trim()) return 'Enter a pattern.'
  if (pattern.length > LIMITS.pattern) return `Keep the pattern under ${LIMITS.pattern} characters.`
  return null
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')

/** The rule as a global RegExp, or null if it is refused. Word boundaries treat `-` as part of a word. */
export function ruleRegExp(r: Pick<HighlightRule, 'pattern' | 'match' | 'caseSensitive'>): RegExp | null {
  if (checkPattern(r.pattern, r.match)) return null
  const flags = r.caseSensitive ? 'g' : 'gi'
  if (r.match === 'regex') return new RegExp(r.pattern, flags)
  if (r.match === 'text') return new RegExp(escapeRe(r.pattern), flags)
  return new RegExp(`(?<![\\w-])${escapeRe(r.pattern)}(?![\\w-])`, flags)
}

// ------------------------------------------------------------------ resolving

/**
 * The rules a terminal uses: the selected sets in list order (the engineer's sets, then the
 * built-in Network set), enabled rules only. Ids of deleted sets are ignored.
 */
export function selectedRules(sets: readonly HighlightRuleSet[], selection: readonly string[] | undefined): HighlightRule[] {
  if (!selection?.length) return []
  const on = new Set(selection)
  return withinBudget([...sets, NETWORK_SET].filter((s) => on.has(s.id)).flatMap((s) => s.rules.filter((r) => r.enabled)).slice(0, LIMITS.active))
}

/**
 * Review 1.5 M5: the work of all rules on one line is bounded together. A rule that would go past
 * the budget is skipped (and a refused one, whose cost is infinite); cheaper ones after it still run.
 * The terminal and the editor's preview both go through it.
 */
export function withinBudget<R extends Pick<HighlightRule, 'pattern' | 'match'>>(all: readonly R[]): R[] {
  let spent = 0
  return all.filter((r) => {
    const c = ruleCost(r)
    if (spent + c > LIMITS.total) return false
    spent += c
    return true
  })
}

/** Every set the editor and the overrides dialog list: the engineer's own, then the built-in one. */
export const allSets = (sets: readonly HighlightRuleSet[]): HighlightRuleSet[] => [...sets, NETWORK_SET]

// ------------------------------------------------------------------ file format

/** Exported file shape. Import validates it in main (main/ux.ts) and gives every set and rule a new id. */
export interface RulesFile {
  hoplineHighlightRules: 1
  sets: { name: string; rules: Omit<HighlightRule, 'id'>[] }[]
}

export const toRulesFile = (sets: readonly HighlightRuleSet[]): RulesFile => ({
  hoplineHighlightRules: 1,
  sets: sets.map((s) => ({ name: s.name, rules: s.rules.map(({ id: _id, ...r }) => (void _id, r)) }))
})
