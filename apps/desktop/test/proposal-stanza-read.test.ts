import { describe, expect, it } from 'vitest'
import type { AgentEvent, Session } from '@shared/types'
import type { ExecResultMsg, PromptInfo } from '@shared/host-protocol'
import { Agent } from '../src/main/agent/agent'
import { AuditLog } from '../src/main/db/audit'
import { openDb } from '../src/main/db'
import type { AgentTab, ExecKind, TabControl } from '../src/main/host/client'
import type { LlmProvider, TurnRequest, TurnResult } from '../src/main/llm/types'
import type { SettingsService } from '../src/main/settings'

/**
 * G3: before a config proposal's card, main reads the changed interface stanza with a guarded,
 * audited, redacted read, and the card carries it. Nothing that changes the device runs before the
 * approval, read-only still refuses the proposal before any read, and a failed read never blocks the card.
 */

type Call = { name: string; input: unknown }

class Scripted implements LlmProvider {
  readonly id = 'scripted'
  constructor(private script: Call[][]) {}
  async turn(_req: TurnRequest): Promise<TurnResult> {
    const step = this.script.shift()
    if (!step) return { message: { role: 'assistant', parts: [{ type: 'text', text: 'Done.' }] }, stop: 'end' }
    return { message: { role: 'assistant', parts: step.map((c, i) => ({ type: 'tool_call' as const, id: `c${i}`, name: c.name, input: c.input })) }, stop: 'tool_use' }
  }
}

function control(outputs: Record<string, ExecResultMsg>) {
  const session = { id: 's1', name: 'r1', host: '10.0.0.1', platform: 'ios' } as unknown as Session
  const sent: { command: string; kind: ExecKind }[] = []
  const prompt: PromptInfo = { mode: 'exec', prompt: 'r1#', hostname: 'r1' }
  const ctl: TabControl = {
    get: (id) => (id === 't1' ? ({ tabId: 't1', session } as AgentTab) : undefined),
    exec: async (_t, command, kind) => {
      sent.push({ command, kind })
      return outputs[command] ?? { status: 'ok', output: '', durationMs: 1, bytes: 0 }
    },
    mode: async () => 'exec',
    prompt: async () => prompt
  }
  return { ctl, sent }
}

const CHANGE = { commands: ['interface Gi0/1', 'description uplink'], rationale: 'x', rollback: ['interface Gi0/1', 'no description'], verify: [{ command: 'show interfaces description', expect: 'uplink' }] }

function run(ctl: TabControl, opts: { stanzaReads?: boolean; readOnly?: boolean } = {}) {
  const audit = new AuditLog(openDb(':memory:'))
  const events: AgentEvent[] = []
  const s = { aiReadOnly: !!opts.readOnly, commandTimeoutMs: 5000, outputCapBytes: 512 * 1024 }
  let agent!: Agent
  const done = new Promise<void>((resolve) => {
    agent = new Agent({
      term: ctl,
      settings: { get: () => s } as unknown as SettingsService,
      audit,
      provider: async () => new Scripted([[{ name: 'propose_config_change', input: CHANGE }]]),
      stanzaReads: opts.stanzaReads ?? true,
      emit: (e) => {
        events.push(e)
        // Reject every card: this test is about what happens before the decision.
        if (e.type === 'proposal') queueMicrotask(() => agent.decide(e.proposalId, false))
        if (e.type === 'done') resolve()
      }
    })
  })
  agent.start({ tabId: 't1', prompt: 'go' })
  return { events, done, audit }
}

const STANZA = 'Building configuration...\n\nCurrent configuration : 120 bytes\n!\ninterface GigabitEthernet0/1\n description old\n ip ospf message-digest-key 1 md5 7 0822455D0A16\nend\n'

describe('G3: the stanza read before a proposal card', () => {
  it('reads the stanza as a read, audits it, redacts it, and puts it on the card; nothing else is sent before the decision', async () => {
    const { ctl, sent } = control({ 'show running-config interface Gi0/1': { status: 'ok', output: STANZA, durationMs: 3, bytes: STANZA.length } })
    const r = run(ctl)
    await r.done
    expect(sent).toEqual([{ command: 'show running-config interface Gi0/1', kind: 'read' }])
    const card = r.events.find((e) => e.type === 'proposal')
    if (card?.type !== 'proposal') throw new Error('no card')
    if (!card.current || !('stanzas' in card.current)) throw new Error('no stanza')
    const lines = card.current.stanzas[0]!.lines
    expect(lines[0]).toBe('interface GigabitEthernet0/1')
    expect(lines).toContain(' description old')
    // The key is redacted before it leaves main.
    expect(lines.join('\n')).not.toContain('0822455D0A16')
    const row = r.audit.list().find((x) => x.command === 'show running-config interface Gi0/1')
    expect(row).toMatchObject({ kind: 'read', decision: 'executed', source: 'agent', approver: null })
    // Shown as a step, like any read.
    expect(r.events.some((e) => e.type === 'step' && e.command === 'show running-config interface Gi0/1' && e.status === 'ok')).toBe(true)
  })

  it('a failed read never blocks the card: it says why, and the plain lines stay', async () => {
    const { ctl } = control({ 'show running-config interface Gi0/1': { status: 'ok', output: "% Invalid input detected at '^' marker.", durationMs: 1, bytes: 40 } })
    const r = run(ctl)
    await r.done
    const card = r.events.find((e) => e.type === 'proposal')
    expect(card?.type === 'proposal' && card.current).toEqual({ error: 'unreadable' })
  })

  it('read-only refuses the proposal before any read', async () => {
    const { ctl, sent } = control({})
    const r = run(ctl, { readOnly: true })
    await r.done
    expect(sent).toEqual([])
    expect(r.events.some((e) => e.type === 'proposal')).toBe(false)
  })

  it('off unless the app turns it on (no read, no `current`)', async () => {
    const { ctl, sent } = control({})
    const r = run(ctl, { stanzaReads: false })
    await r.done
    expect(sent).toEqual([])
    const card = r.events.find((e) => e.type === 'proposal')
    expect(card?.type === 'proposal' && card.current).toBeUndefined()
  })
})
