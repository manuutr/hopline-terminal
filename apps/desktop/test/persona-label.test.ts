import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent, Settings } from '@shared/types'

/** Each answer keeps the persona that produced it: switching persona later does not relabel it. */

let runs = 0
vi.stubGlobal('window', {
  netaira: {
    agent: { run: vi.fn(async () => ({ runId: `run-${++runs}` })), onEvent: () => () => {}, reset: async () => {}, cancel: async () => {}, decide: async () => {} },
    workspaceChat: { ask: vi.fn(async () => ({ text: 'ok', devices: [] })), onProgress: () => () => {}, cancel: async () => {}, reset: async () => {} }
  },
  addEventListener: () => {},
  removeEventListener: () => {}
})

const { useUi } = await import('../src/renderer/src/store')
const { useAi } = await import('../src/renderer/src/features/ai/store')
const { askWorkspace, useWorkspaceChat } = await import('../src/renderer/src/features/ai/workspace-chat')

const NIGHT = { id: 'user:11111111-2222-4333-8444-555555555555', name: 'Nightshift', avatar: 'builtin:terse', about: 'Short.' }
const settings = (assistantPersonaId: string) => ({ aiConfigured: true, hasApiKey: true, assistantPersonas: [NIGHT], assistantPersonaId }) as unknown as Settings

describe('persona labels', () => {
  it('device chat: an answer keeps the persona of its run after a switch; the next run uses the new one', async () => {
    useUi.setState({ settings: settings('builtin:aira') })
    const answer = async (prompt: string) => {
      await useAi.getState().ask('t1', prompt)
      const runId = useAi.getState().byTab['t1']!.runId!
      useAi.getState().apply({ type: 'text', runId, tabId: 't1', text: 'answer' } as AgentEvent)
      useAi.getState().apply({ type: 'done', runId, tabId: 't1' } as AgentEvent)
    }
    await answer('first')
    useUi.setState({ settings: settings(NIGHT.id) })
    await answer('second')
    const answers = useAi.getState().byTab['t1']!.entries.filter((e) => e.kind === 'assistant')
    expect(answers.map((e) => e.kind === 'assistant' && e.persona)).toEqual([
      { name: 'Aira', avatar: 'builtin:aira' },
      { name: 'Nightshift', avatar: 'builtin:terse' }
    ])
  })

  it('workspace chat: a turn keeps the persona it was asked with', async () => {
    useUi.setState({ settings: settings(NIGHT.id) })
    useWorkspaceChat.setState({ turns: [], draft: '' })
    await askWorkspace('What is OSPF?')
    useUi.setState({ settings: settings('builtin:teacher') })
    expect(useWorkspaceChat.getState().turns[0]!.persona).toEqual({ name: 'Nightshift', avatar: 'builtin:terse' })
  })
})
