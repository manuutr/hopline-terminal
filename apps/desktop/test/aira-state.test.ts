import { describe, expect, it } from 'vitest'
import type { Entry } from '../src/renderer/src/features/ai/store'
import { activityKey, AIRA_STATES, airaActivity, airaActivityState, airaActivityText, deriveAiraState, lastRunFailed, parseActivityKey, providerStatus, runPhase, type AiraInputs } from '../src/renderer/src/features/ai/aira-state'

const rest: AiraInputs = { configured: true, provider: 'none', readOnly: false, phase: null, listening: false, failed: false, succeeded: false }
const at = (o: Partial<AiraInputs>) => deriveAiraState({ ...rest, ...o })

const user: Entry = { kind: 'user', id: 'u', text: 'q' }
const step = (status: 'running' | 'ok'): Entry => ({ kind: 'step', id: 's' + status, command: 'show version', status, cmdKind: 'read' })
const answer = (text: string): Entry => ({ kind: 'assistant', id: 'a', text, thinking: '' })
const card = (state: 'pending' | 'approved' | 'rejected'): Entry => ({ kind: 'proposal', id: 'p', commands: ['interface Gi1/0/2', 'description x'], rationale: '', state })

describe('runPhase', () => {
  it('thinking before anything arrives', () => expect(runPhase([user])).toBe('thinking'))
  it('working while a device command runs', () => expect(runPhase([user, step('running')])).toBe('working'))
  it('thinking again once the command is done', () => expect(runPhase([user, step('ok')])).toBe('thinking'))
  it('writing once answer text streams', () => expect(runPhase([user, step('ok'), answer('BGP is up')])).toBe('writing'))
  it('waiting while a card waits for a decision', () => expect(runPhase([user, card('pending')])).toBe('waiting'))
  it('a rejected card is not waiting', () => expect(runPhase([user, card('rejected')])).toBe('thinking'))
})

describe('deriveAiraState', () => {
  it('idle at rest', () => expect(at({})).toBe('idle'))
  it('every result is a known state', () => {
    for (const phase of [null, 'thinking', 'working', 'writing', 'waiting'] as const)
      for (const readOnly of [false, true])
        for (const provider of ['none', 'warn', 'down'] as const) expect(AIRA_STATES).toContain(at({ phase, readOnly, provider, listening: true, failed: true }))
  })
  it('a run beats every resting state', () => {
    const noisy = { listening: true, failed: true, succeeded: true, provider: 'down' as const, readOnly: true }
    expect(at({ ...noisy, phase: 'working' })).toBe('working')
    expect(at({ ...noisy, phase: 'thinking' })).toBe('thinking')
    expect(at({ ...noisy, phase: 'writing' })).toBe('thinking')
  })
  it('waiting for approval is a warning, or read-only when read-only is on (the card is disarmed)', () => {
    expect(at({ phase: 'waiting' })).toBe('warning')
    expect(at({ phase: 'waiting', readOnly: true })).toBe('readonly')
  })
  it('success shows briefly, before a failure or a provider problem', () => {
    expect(at({ succeeded: true, provider: 'warn' })).toBe('success')
  })
  it('a failed run or an unreachable provider is an error', () => {
    expect(at({ failed: true })).toBe('error')
    expect(at({ provider: 'down' })).toBe('error')
  })
  it('a problem you can fix is a warning, above typing and read-only', () => {
    expect(at({ provider: 'warn', listening: true, readOnly: true })).toBe('warning')
  })
  it('a provider problem shows only once a model is connected (setup is not a problem)', () => {
    expect(at({ configured: false, provider: 'down' })).toBe('idle')
  })
  it('listening above read-only; read-only only when nothing else happens', () => {
    expect(at({ listening: true, readOnly: true })).toBe('listening')
    expect(at({ readOnly: true })).toBe('readonly')
  })
})

describe('lastRunFailed', () => {
  it('an error as the last entry', () => expect(lastRunFailed([user, { kind: 'error', id: 'e', text: 'Cannot reach the Ollama server.' }])).toBe(true))
  it('a newer question clears it', () => expect(lastRunFailed([{ kind: 'error', id: 'e', text: 'x' }, user])).toBe(false))
  it('the "no provider yet" race is not a failure', () => expect(lastRunFailed([user, { kind: 'error', id: 'e', text: 'No AI provider is connected.' }])).toBe(false))
})

describe('providerStatus (G5: words, never a bare dot)', () => {
  it('fine: nothing to say', () => expect(providerStatus({ ok: true, provider: 'anthropic' }, 'Anthropic')).toEqual({ level: 'none', text: '' }))
  it('unreachable is danger, with Retry', () => expect(providerStatus({ ok: false, code: 'network', provider: 'anthropic' }, 'Anthropic')).toMatchObject({ level: 'down', text: "Can't reach Anthropic", actionLabel: 'Retry' }))
  it('Ollama not answering says it is not running', () => expect(providerStatus({ ok: false, code: 'network', provider: 'ollama' }, 'Ollama')).toMatchObject({ level: 'down', text: "Ollama isn't running" }))
  it('a missing key is a warning you can fix', () => expect(providerStatus({ ok: false, code: 'no_key', provider: 'openai' }, 'OpenAI')).toMatchObject({ level: 'warn', text: 'No API key', actionLabel: 'Add' }))
  it('an account that is not signed in', () => expect(providerStatus({ ok: false, code: 'no_key', provider: 'codex' as never }, 'ChatGPT', true)).toMatchObject({ level: 'warn', text: 'Not signed in' }))
  it('no code (an older main) is a calm warning, not danger', () => expect(providerStatus({ ok: false, provider: 'anthropic' }, 'Anthropic').level).toBe('warn'))
})

describe('airaActivity (owner requirement 5: the session she acts on)', () => {
  const thread = (entries: Entry[], runId?: string, from = 0) => ({ entries, ...(runId ? { runId } : {}), run: { from, persona: { avatar: 'builtin:aira' } } })
  it('nothing without an open run, even with a pending card left over', () => {
    expect(airaActivity(undefined)).toBeNull()
    expect(airaActivity(thread([user, card('pending')]))).toBeNull()
  })
  it('thinking, then reading a command, then writing', () => {
    expect(airaActivity(thread([user], 'r1'))).toMatchObject({ phase: 'thinking' })
    expect(airaActivity(thread([user, step('running')], 'r1'))).toEqual({ phase: 'working', command: 'show version', read: true, avatar: 'builtin:aira' })
    expect(airaActivity(thread([user, step('ok'), answer('ok')], 'r1'))).toMatchObject({ phase: 'writing' })
  })
  it('a configuration line runs; a pending card waits for you', () => {
    const cfg: Entry = { kind: 'step', id: 'c', command: 'interface Gi1/0/2', status: 'running', cmdKind: 'config' }
    expect(airaActivity(thread([user, cfg], 'r1'))).toMatchObject({ phase: 'working', read: false })
    expect(airaActivity(thread([user, card('pending')], 'r1'))).toMatchObject({ phase: 'waiting' })
  })
  it('only the current run counts: an older running step before `run.from` is ignored', () => {
    expect(airaActivity(thread([user, step('running'), user], 'r2', 2))).toMatchObject({ phase: 'thinking' })
  })
  it('the key round-trips, so a selector can return a primitive', () => {
    for (const a of [null, { phase: 'thinking' as const }, { phase: 'working' as const, command: 'show ip bgp summary', read: true, avatar: 'builtin:aira' }, { phase: 'working' as const, command: 'no shutdown', read: false }])
      expect(parseActivityKey(activityKey(a))).toEqual(a)
  })
  it('one wording everywhere', () => {
    expect(airaActivityText({ phase: 'thinking' })).toBe('Aira is thinking…')
    expect(airaActivityText({ phase: 'writing' })).toBe('Aira is writing…')
    expect(airaActivityText({ phase: 'working', command: 'show version', read: true })).toBe('Aira is reading show version')
    expect(airaActivityText({ phase: 'working', command: 'no shutdown', read: false })).toBe('Aira is running no shutdown')
    expect(airaActivityText({ phase: 'waiting' })).toBe('Aira is waiting for you')
  })
  it('her pose while acting: working, thinking, waiting (read-only when the card is disarmed)', () => {
    expect(airaActivityState({ phase: 'working' }, false)).toBe('working')
    expect(airaActivityState({ phase: 'writing' }, false)).toBe('thinking')
    expect(airaActivityState({ phase: 'waiting' }, false)).toBe('warning')
    expect(airaActivityState({ phase: 'waiting' }, true)).toBe('readonly')
  })
})
