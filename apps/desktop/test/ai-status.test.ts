import { describe, expect, it } from 'vitest'
import type { Entry } from '../src/renderer/src/features/ai/store'
import { explainDisplay, fmtBytes, fmtElapsed, liveVerb, rowState, runSummary, startsOpen } from '../src/renderer/src/features/ai/status'

const user = (id = 'u'): Entry => ({ kind: 'user', id, text: 'why is bgp down' })
const step = (command: string, status: Extract<Entry, { kind: 'step' }>['status'], cmdKind?: string): Entry => ({ kind: 'step', id: command, command, status, cmdKind })
const said = (text: string): Entry => ({ kind: 'assistant', id: 'a', text, thinking: '' })
const card = (state: 'pending' | 'approved', actions = false): Entry => ({
  kind: 'proposal',
  id: 'p',
  commands: ['interface Gi0/1', 'description x'],
  rationale: '',
  state,
  ...(actions ? { change: { phase: 'awaiting', actions: ['confirm', 'rollback'] } as never } : {})
})

describe('liveVerb (status line, LIVENESS-AI.md feature 11)', () => {
  it('thinks before anything happened', () => {
    expect(liveVerb([user()], 'R1')).toBe('Thinking')
    expect(liveVerb([user(), { kind: 'assistant', id: 'a', text: '', thinking: 'hmm' }], 'R1')).toBe('Thinking')
  })
  it('names the running read and the device', () => {
    expect(liveVerb([user(), step('show ip bgp summary', 'running', 'read')], 'R1')).toBe('Reading show ip bgp summary on R1')
    expect(liveVerb([user(), step('show clock', 'running')])).toBe('Reading show clock')
  })
  it('says Running for anything that is not a read', () => {
    expect(liveVerb([user(), step('clear counters', 'running', 'disruptive')], 'R1')).toBe('Running clear counters on R1')
  })
  it('a finished step leaves the run thinking again', () => {
    expect(liveVerb([user(), step('show clock', 'ok', 'read')], 'R1')).toBe('Thinking')
  })
  it('a running step of an earlier question does not count', () => {
    expect(liveVerb([step('show clock', 'running', 'read'), user()], 'R1')).toBe('Thinking')
  })
  it('writes while answer text streams', () => {
    expect(liveVerb([user(), step('show clock', 'ok', 'read'), said('BGP is')], 'R1')).toBe('Writing the answer')
  })
  it('waits for the user on a pending card or an applied change', () => {
    expect(liveVerb([user(), card('pending')], 'R1')).toBe('Waiting for your approval')
    expect(liveVerb([user(), card('approved', true)], 'R1')).toBe('Waiting for you to confirm or roll back')
    expect(liveVerb([user(), card('pending'), step('show clock', 'running', 'read')], 'R1')).toBe('Waiting for your approval')
  })
})

describe('formatting', () => {
  it('bytes in SI units', () => {
    expect(fmtBytes(0)).toBe('0 B')
    expect(fmtBytes(999)).toBe('999 B')
    expect(fmtBytes(2100)).toBe('2.1 kB')
    expect(fmtBytes(2149)).toBe('2.1 kB')
    expect(fmtBytes(1_400_000)).toBe('1.4 MB')
    expect(fmtBytes(-1)).toBe('')
  })
  it('elapsed in tenths, then minutes and seconds (lib/time)', () => {
    expect(fmtElapsed(4200)).toBe('4.2s')
    expect(fmtElapsed(0)).toBe('0.0s')
    expect(fmtElapsed(59_940)).toBe('59.9s')
    expect(fmtElapsed(65_000)).toBe('1m 05s')
    expect(fmtElapsed(-5)).toBe('0.0s')
  })
  it('run summary', () => {
    expect(runSummary(6200, 3)).toBe('Answered in 6.2s · 3 steps')
    expect(runSummary(6200, 1)).toBe('Answered in 6.2s · 1 step')
    expect(runSummary(900, 0)).toBe('Answered in 0.9s')
  })
})

describe('step rows', () => {
  it('maps device statuses to row states', () => {
    expect(rowState('running')).toBe('running')
    expect(rowState('ok')).toBe('done')
    expect(rowState('blocked')).toBe('blocked')
    expect(rowState('refused')).toBe('blocked')
    expect(rowState('timeout')).toBe('failed')
    expect(rowState('error')).toBe('failed')
  })
  it('only blocked and refused steps start open', () => {
    expect(startsOpen('blocked')).toBe(true)
    expect(startsOpen('refused')).toBe(true)
    expect(startsOpen('ok')).toBe(false)
    expect(startsOpen('running')).toBe(false)
  })
})

describe('explainDisplay (feature 10: the question as typed)', () => {
  it('shows a short human line, never the model instructions', () => {
    expect(explainDisplay('why-error', 'show ip bgp sumary')).toBe('Why did the device reject `show ip bgp sumary`?')
    expect(explainDisplay('fix', 'show ip bgp sumary')).toBe('How do I fix `show ip bgp sumary`?')
    expect(explainDisplay('summarize', 'the last 12 minutes')).toBe('Summarize the last 12 minutes.')
    expect(explainDisplay('explain')).toBe('Explain this output.')
    expect(explainDisplay('explain', 'show version')).toContain('Explain this output')
  })
  it('a backtick in the subject cannot break the code span', () => {
    expect(explainDisplay('why-error', 'echo `x`')).toBe("Why did the device reject `echo 'x'`?")
  })
})
